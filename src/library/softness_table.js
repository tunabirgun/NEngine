/**
 * NEngine Provisional Softness Values Table (Pure Data, Zero Imports)
 *
 * Replaceable values file for `softness.js`. Every entry mirrors the survey fields:
 *   - `group`: material class (`tissue`, `wood`, `stone`, `metal`, `foam`, `fill`, `upholstery`, `textile`, `leather`)
 *   - `modulus`: `{ value, lo, hi, loadCase, basis, src }` in Pa
 *   - `poisson`: `{ value, lo, hi, basis, src }` (dimensionless, `< 0.5`)
 *   - `layerThickness`: `{ value, lo, hi, basis, src }` in metres (`null` for solid bulk materials)
 *   - `maxStrain`: `{ value, lo, hi, basis, src }` in `(0, 1]` (densification / drawing working limit)
 *   - `recovery`: `{ value, lo, hi, basis, src }` in seconds to ~90% return (`null` when unknown)
 *   - `standard`: optional trade test reading `{ value, unit }`
 *   - `note`: plain-English note on measurement conditions and unit conversion
 *
 * To swap in a wider researched dataset, replace this file (or pass a custom table to
 * `softnessOf`, `shareOfYield`, `yieldUnder`, and `validateSoftnessTable`).
 */

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

const q = (value, lo, hi, basis, src) => ({ value, lo, hi, basis, src });
const mod = (value, lo, hi, loadCase, basis, src) => ({ value, lo, hi, loadCase, basis, src });
const assume = (value, lo, hi) => q(value, lo, hi, 'assumed', 'ASSUMED');

export const SOFTNESS_SOURCES = Object.freeze({
  ASSUMED: 'Working assumption without a measured source',
  FPL2010: 'Forest Products Laboratory (2010), Wood Handbook, FPL-GTR-190',
  ETBMOD: 'The Engineering ToolBox, Young\'s modulus - tensile and yield strength for common materials',
  ETBPOISSON: 'The Engineering ToolBox, Poisson\'s ratio for common materials',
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
});

export const SOFTNESS_ALIASES = Object.freeze({
  seatFoam: 'polyurethaneFoam',
  seat_foam: 'polyurethaneFoam',
  woolCloth: 'wool',
  wool_cloth: 'wool',
});

const TISSUE_NU = q(0.49, 0.48, 0.495, 'spec', 'REMUS2024');
const FOAM_NU = assume(0.1, 0, 0.2);

export const SOFTNESS_TABLE = deepFreeze({
  // Body soft tissues at rest over bone (working drawing mechanics; no medical claims)
  thigh: {
    group: 'tissue',
    modulus: mod(14000, 8500, 35000, 'indentation', 'calc', 'WANG2026'),
    poisson: TISSUE_NU,
    layerThickness: q(0.044, 0.03, 0.065, 'rec', 'MECHELLI2023'),
    maxStrain: assume(0.2, 0.15, 0.25),
    recovery: assume(0.5, 0.2, 1.5),
    standard: { value: 2.1, unit: 'm/s SWV seated' },
    note: 'Seated relaxed rectus femoris SWV 2.10 m/s (E = 3*rho*v^2 = 13.8 kPa; supine 1.83 m/s = 10.5 kPa); anterior thigh fat + muscle 44 mm over femur; 20% drawing limit.',
  },
  buttock: {
    group: 'tissue',
    modulus: mod(45000, 26000, 62000, 'sitting person', 'calc', 'ISOGAI2022'),
    poisson: TISSUE_NU,
    layerThickness: q(0.068, 0.045, 0.09, 'rec', 'ISOGAI2022'),
    maxStrain: assume(0.35, 0.25, 0.45),
    recovery: assume(0.8, 0.3, 2),
    standard: { value: 68.1, unit: 'mm unloaded layer' },
    note: 'Gluteal unloaded fat 12.6 mm (26.1 kPa at 1 N) + muscle 55.5 mm (62.2 kPa at 5 N); series effective modulus ~49 kPa, rounded to 45 kPa in band.',
  },
  calf: {
    group: 'tissue',
    modulus: mod(16500, 11000, 25000, 'indentation', 'rec', 'RYU2017'),
    poisson: TISSUE_NU,
    layerThickness: q(0.025, 0.015, 0.038, 'est', 'MAY2021'),
    maxStrain: assume(0.12, 0.08, 0.16),
    recovery: assume(0.4, 0.2, 1),
    standard: { value: 16.5, unit: 'kPa SWE relaxed' },
    note: 'Relaxed gastrocnemius SWE 16.5 kPa (soleus 14.5 kPa); medial gastrocnemius 16.4 mm plus underlying soleus and fat (~25 mm); 12% drawing limit.',
  },
  knee: {
    group: 'tissue',
    modulus: mod(36000, 25000, 80000, 'indentation', 'rec', 'BREDA2020'),
    poisson: TISSUE_NU,
    layerThickness: q(0.006, 0.003, 0.012, 'est', 'ELKAYALI2025'),
    maxStrain: assume(0.06, 0.04, 0.08),
    recovery: assume(0.3, 0.1, 0.8),
    standard: { value: 35.7, unit: 'kPa SWE patellar' },
    note: 'Healthy relaxed patellar tendon SWE 30.4-35.7 kPa over thin pre-patellar soft cover (~6 mm); 6% drawing limit.',
  },
  shin: {
    group: 'tissue',
    modulus: mod(40600, 15000, 80000, 'indentation', 'rec', 'RYU2017'),
    poisson: TISSUE_NU,
    layerThickness: q(0.006, 0.002, 0.014, 'est', 'ELKAYALI2025'),
    maxStrain: assume(0.06, 0.04, 0.08),
    recovery: assume(0.3, 0.1, 0.8),
    standard: { value: 40.6, unit: 'kPa SWE tibialis' },
    note: 'Relaxed tibialis anterior SWE 40.6 kPa; thin pretibial soft layer over anterior tibia (~6 mm); 6% drawing limit.',
  },
  belly: {
    group: 'tissue',
    modulus: mod(15000, 10000, 25000, 'indentation', 'calc', 'REMUS2024'),
    poisson: TISSUE_NU,
    layerThickness: q(0.055, 0.03, 0.09, 'est', 'REMUS2024'),
    maxStrain: assume(0.3, 0.2, 0.4),
    recovery: assume(0.6, 0.2, 1.5),
    standard: { value: 13.3, unit: 'N at 30 mm (R=10 mm)' },
    note: 'Relaxed anterior abdomen macro-indentation (2.64 N at 10 mm, 13.3 N at 30 mm; Ogden c = 5-7 kPa -> E ~ 15 kPa); abdominal skinfold 20.9 mm plus wall.',
  },
  palm: {
    group: 'tissue',
    modulus: mod(50000, 25000, 90000, 'finger press', 'calc', 'SPARTACUS2021'),
    poisson: TISSUE_NU,
    layerThickness: q(0.005, 0.0025, 0.01, 'est', 'SPARTACUS2021'),
    maxStrain: assume(0.25, 0.15, 0.35),
    recovery: assume(0.3, 0.1, 0.8),
    standard: { value: 0.26, unit: 'N/mm (3 mm tip, 0.2 Hz)' },
    note: 'Palmar low-rate indentation 0.26 N/mm small to 0.54 N/mm large deformation over ~2.8 mm at trapezium (~5 mm mean palm pad); Hayes layer conversion ~37-76 kPa.',
  },

  // Hard solids (wood, stone, steel)
  wood: {
    group: 'wood',
    modulus: mod(1.1e10, 9e9, 1.31e10, 'elastic', 'rec', 'ETBMOD'),
    poisson: q(0.37, 0.35, 0.45, 'rec', 'FPL2010'),
    layerThickness: null,
    maxStrain: assume(0.005, 0.002, 0.01),
    recovery: null,
    standard: { value: 11, unit: 'GPa oak along grain' },
    note: 'Oak longitudinal Young\'s modulus 11 GPa (FPL red/white oak 10.5-13.1 GPa; Poisson mu_LR 0.350-0.369, mu_LT 0.428-0.448).',
  },
  stone: {
    group: 'stone',
    modulus: mod(5.2e10, 4e10, 7e10, 'elastic', 'rec', 'ETBMOD'),
    poisson: q(0.25, 0.2, 0.3, 'rec', 'ETBPOISSON'),
    layerThickness: null,
    maxStrain: assume(0.001, 0.0005, 0.002),
    recovery: null,
    standard: { value: 52, unit: 'GPa granite' },
    note: 'Granite Young\'s modulus 52 GPa, Poisson\'s ratio 0.20-0.30.',
  },
  steel: {
    group: 'metal',
    modulus: mod(2e11, 1.8e11, 2.1e11, 'elastic', 'rec', 'ETBMOD'),
    poisson: q(0.303, 0.265, 0.305, 'rec', 'ETBPOISSON'),
    layerThickness: null,
    maxStrain: assume(0.002, 0.001, 0.005),
    recovery: null,
    standard: { value: 200, unit: 'GPa ASTM A36' },
    note: 'Structural carbon steel ASTM A36 Young\'s modulus 200 GPa; mild steel Poisson\'s ratio 0.303 (cast to stainless 0.265-0.305).',
  },

  // Cushion fills, upholstery, textiles, leather
  polyurethaneFoam: {
    group: 'foam',
    modulus: mod(44900, 16100, 65000, 'compression 25%', 'rec', 'GOSSELIN2015'),
    poisson: FOAM_NU,
    layerThickness: q(0.1, 0.04, 0.2, 'rec', 'GOSSELIN2015'),
    maxStrain: q(0.7, 0.65, 0.75, 'rec', 'GUAN2026'),
    recovery: assume(0.2, 0.1, 0.5),
    standard: { value: 181.3, unit: 'N IFD 25% (203 mm)' },
    note: 'Vitafoam Reflex 35M open-cell seat foam (37.3 kg/m^3, 100 mm, E = 44.9 kPa, 25% IFD 181.3 N, 65% IFD 550.7 N); softer memory foam down to 16.1 kPa; densifies at 65-75%.',
  },
  down: {
    group: 'fill',
    modulus: mod(1500, 240, 3500, 'sitting person', 'calc', 'WILDE2004'),
    poisson: q(0, 0, 0.05, 'spec', 'WILDE2004'),
    layerThickness: assume(0.15, 0.06, 0.25),
    maxStrain: q(0.75, 0.65, 0.85, 'est', 'WILDE2004'),
    recovery: assume(1.5, 0.5, 4),
    standard: { value: 12, unit: 'N at 56% strain (0.25 m dia)' },
    note: 'Goose down cylinder uniaxial compression (0.25 m dia): 4 N at 34% strain (0.24 kPa) and 12 N at 56% (0.44 kPa), stiffening to ~1.5 kPa under sitting load; Poisson ratio 0.',
  },
  upholstery: {
    group: 'upholstery',
    modulus: mod(25000, 15000, 45000, 'sitting person', 'calc', 'GUAN2026'),
    poisson: FOAM_NU,
    layerThickness: q(0.12, 0.05, 0.2, 'est', 'GOSSELIN2015'),
    maxStrain: q(0.65, 0.6, 0.75, 'rec', 'GUAN2026'),
    recovery: assume(0.3, 0.1, 1),
    standard: { value: 181.2, unit: 'N IFD 25% double-layer' },
    note: 'Multi-layer sofa/seat upholstery cushion combining soft comfort layer and support foam (25% IFD 132-252 N -> effective modulus ~16-31 kPa, typical 25 kPa).',
  },
  wool: {
    group: 'textile',
    modulus: mod(18000, 12000, 35000, 'compression 25%', 'est', 'NAUJOKAITYTE2007'),
    poisson: assume(0.15, 0.05, 0.3),
    layerThickness: q(0.003, 0.0005, 0.015, 'est', 'NAUJOKAITYTE2007'),
    maxStrain: q(0.45, 0.25, 0.6, 'est', 'NAUJOKAITYTE2007'),
    recovery: assume(0.3, 0.1, 1),
    standard: { value: 30, unit: '% EMC at 4.9 kPa KES-FB3' },
    note: 'Provisional lateral compression estimate from KES-FB3 woven textile compression (4.85 kPa / 0.23-0.39 EMC = 12-21 kPa) and wool felt bulk density 320 kg/m^3; to be replaced by dedicated wool survey.',
  },
  leather: {
    group: 'leather',
    modulus: mod(7.2e7, 7.2e6, 1e8, 'elastic', 'rec', 'MIHAI2022'),
    poisson: q(0.4, 0.3, 0.48, 'est', 'MIHAI2022'),
    layerThickness: q(0.0015, 0.0009, 0.004, 'rec', 'MIHAI2022'),
    maxStrain: assume(0.15, 0.08, 0.25),
    recovery: assume(0.2, 0.05, 0.5),
    standard: { value: 72, unit: 'MPa calfskin (1.2 mm)' },
    note: 'Unprocessed calfskin 1.2 mm thick, Young\'s modulus 72 MPa (CV 29%; stitched/perforated 7.2-70 MPa). Paper measured anisotropic tensile Poisson 0.60; isotropic effective 0.40 estimated.',
  },
});
