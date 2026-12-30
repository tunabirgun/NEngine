# SPDX-License-Identifier: MIT
# Translated from src/library/physical.js. Do not edit.
"""NEngine Physical Properties Registry (Pure Data & Mechanics, No Rendering Dependency)

SI units and radians throughout: metres, kilograms, seconds, newtons, cd/m^2, kelvin.

  1. `SOURCES`, `BASIS`, `LOAD_CASES` — Citation strings, provenance and elasticity test cases
  2. `MATERIALS`, `FRICTION`      — Density, gloss, refraction, elasticity, restitution, friction
  3. `FAMILY_BANDS`               — Plausible size, mass and bulk-density envelopes per family
  4. `*Part`, `composeBody`       — Mass, 3D centre of mass and inertia tensor from parts
  5. `tipAngle`, `loadedTip`      — Static and loaded overturning about a support polygon
  6. `compoundPendulum`, ...      — Suspended periods, amplitude-dependent air damping
  7. `CLOSER_SIZES`, ...          — Hinge inertia, closer moment, and force at the hand
  8. `defineVariants`, ...        — `family.variant` rows, their validator, and queries

Provenance classes: `rec` recorded on an object or in a measurement, `spec` published by a
maker or a standard, `calc` derived from geometry or theory, `est` interpolated from similar
recorded objects, `assumed` a working value without a measured source.
"""
import math
from ..js import (Obj, RangeError, Regex, at as js_at, default, div, entries, every, fields, fixed, freeze_data, get,
    has_own, includes, iround, is_finite, is_integer, is_number, is_object, join, keys, length as js_length, merge, nil,
    omit, rem, slice_of, sort, split, take, text, truthy, undefined, values)
GRAVITY = 9.80665
AIR_DENSITY = 1.204

PI = math.pi

def clamp01(v):
    return 0 if v < 0 else 1 if v > 1 else v

def deepFreeze(value):
    return freeze_data(value, True)

def assertPositive(value, label, fn=undefined):
    if not is_number(value) or not is_finite(value) or value <= 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite and positive (got {text(value)})")
    return value

def assertFinite(value, label, fn=undefined):
    if not is_number(value) or not is_finite(value):
        raise RangeError(f"{text(fn)}: {text(label)} must be finite (got {text(value)})")
    return value

def assertVec3(v, label, fn):
    if not isinstance(v, list) or len(v) != 3 or not every(v, is_finite):
        raise RangeError(f"{text(fn)}: {text(label)} must be three finite numbers")
    return v

# ── 1. Provenance ────────────────────────────────────────────────────────────
BASIS = freeze_data(["rec", "spec", "calc", "est", "assumed", "judged"])
LOAD_CASES = freeze_data(["elastic", "compression", "indentation", "sitting person", "finger press", "walking foot"])

SOURCES = freeze_data(Obj({"ASSUMED": "Working assumption without a measured source",
    "DESIGN": "Factory default dimensions; a composite period form, not a survey of one object",
    "FPL2010": "Forest Products Laboratory (2010), Wood Handbook, FPL-GTR-190",
    "WOODDB": "Meier, E., The Wood Database, average dried weight records",
    "NISTX": "NIST, X-Ray Mass Attenuation Coefficients, tables 1 and 2 (material densities)",
    "ETBSOLID": "The Engineering ToolBox, Solids: densities",
    "ETBMETAL": "The Engineering ToolBox, Metals and alloys: densities",
    "ETBFRIC": "The Engineering ToolBox, Friction: coefficients for common materials",
    "ETBREFR": "The Engineering ToolBox, Refractive index of common solids",
    "ETBMOD": "The Engineering ToolBox, Young's modulus - tensile and yield strength for common materials",
    "ETBPOISSON": "The Engineering ToolBox, Poisson's ratio for common materials",
    "JOHNSON1985": "Johnson, K. L. (1985), Contact Mechanics, Cambridge University Press",
    "POPOV2010": "Popov, V. L. (2010), Contact Mechanics and Friction, Springer",
    "WANG2026": "Wang, Y. et al. (2026), Shear wave elastography for assessing rectus femoris stiffness, Front. Bioeng. Biotechnol. 14:1768039",
    "MECHELLI2023": "Mechelli, F. et al. (2023), Clinical utility of ultrasound imaging for measuring anterior thigh thickness, Phys. Ther. 103",
    "ISOGAI2022": "Isogai, K. et al. (2022), Young's moduli of subcutaneous tissues and muscles under different loads at the gluteal region, J. Phys. Ther. Sci. 34:777",
    "RYU2017": "Ryu, J. & Jeong, W. K. (2017), Current status of musculoskeletal application of shear wave elastography, Ultrasonography 36(3):185",
    "MAY2021": "May, S., Locke, S. & Kingsley, M. (2021), Reliability of ultrasonographic measurement of muscle architecture of the gastrocnemius, PLoS ONE 16(9):e0258014",
    "BREDA2020": "Breda, S. J. et al. (2020), Patellar tendon stiffness measured with shear-wave elastography, Eur. Radiol. 30",
    "ELKAYALI2025": "El Kayali, M. K. D. et al. (2025), Local soft tissue thickness and alignment in total knee arthroplasty, Arthroplasty 7",
    "REMUS2024": "Remus, R. et al. (2024), Soft tissue material properties based on human abdominal in vivo macro-indenter measurements, Front. Bioeng. Biotechnol. 12:1384062",
    "SPARTACUS2021": "Spartacus, V. et al. (2021), In vivo soft tissue compressive properties of the human hand, PLoS ONE 16(12):e0261008",
    "GOSSELIN2015": "Gosselin, G. & Fagan, M. (2015), Foam pads properties and their effects on posturography, J. NeuroEngineering Rehabil. 12:76",
    "GUAN2026": "Guan, Y. et al. (2026), Enhanced comfort and biomechanical performance of seat cushions via double-layer foam design, Front. Bioeng. Biotechnol.",
    "WILDE2004": "Wilde, T. P. (2004), An Energy Based Model for the Compressive Behavior of Goose Down, M.S. thesis, Georgia Institute of Technology",
    "NAUJOKAITYTE2007": "Naujokaityte, L. & Strazdiene, E. (2007), The effect of finishing upon textile mechanical properties at low loading, Materials Science 13(3):249",
    "SZATKOWSKI2025": "Szatkowski, P. (2025), Chemical modifications of sheep wool fibers and mechanical properties, Materials 18(13):3056",
    "MIHAI2022": "Mihai, A. et al. (2022), Mechanical parameters of leather in relation to technological processing of footwear uppers, Materials 15(15):5107",
    "RUBIN1985": "Rubin, M. (1985), Optical properties of soda lime silica glasses",
    "PBVALUES": "Palmqvist, A., Physically Based: measured values for rendering materials",
    "FACTBOOK2006": "The Physics Factbook (2006), Coefficients of restitution",
    "EN1022": "EN 1022:2018, Furniture seating: determination of stability (load table)",
    "EN1154": "EN 1154:2003, Controlled door closing devices (power-size table)",
    "ADA2010": "US Access Board (2010), ADA Standards, sections 404, 902 and 903",
    "ADM2016": "Approved Document M corrigenda (2016), door opening forces, England",
    "BIFMA2006": "Openshaw, S. & Taylor, E. (2006), Ergonomics and Design (BIFMA guideline values)",
    "NKBA": "National Kitchen & Bath Association, Kitchen Planning Guidelines",
    "VAM": "Victoria and Albert Museum, collection records (dimensions and weights)",
    "MET": "The Metropolitan Museum of Art, collection records (dimensions and weights)",
    "MOMA": "The Museum of Modern Art, collection dataset (dimensions)",
    "SMG": "Science Museum Group, collection records (dimensions and weights)",
    "CMA": "The Cleveland Museum of Art, open access records (dimensions)",
    "MAKERS": "Makers' published specification sheets for current products",
    "SMPTE431": "SMPTE 431-1 (2006), D-Cinema quality: screen luminance and chromaticity",
    "FACEPLATE": "US Patent 6,459,196 (2002), Cathode-ray tube (faceplate radius convention)",
    "CARSON1952": "Carson, F. T. & Worthington, V. (1952), Stiffness of paper, J. Res. NBS 49",
    "JIA2015": "Jia, P., Andreotti, B. & Claudin, P. (2015), Paper waves in the wind",
    "ARORA2006": "Arora, A. et al. (2006), Study of the damped pendulum",
    "LEE2020": "Lee, K.-R. & Ju, Y.-G. (2020), Resistance coefficients of pendulum motion",
    "BAKER1974": "Baker, R. R. (1974), Temperature distribution inside a burning cigarette, Nature 247",
    "RICE1976": "Rice, R. L. & Scherbak, M. (1976), Burn characteristics of cigars",
    "NCI": "US National Cancer Institute, Cigar smoking and cancer (tobacco mass per cigar)",
    "BRADLEY2011": "Bradley, S. M. & Hernandez, C. R. (2011), Geriatric assistive devices",
    "VITRUVIUS": "Vitruvius, The Ten Books on Architecture, trans. Morgan, M. H. (1914), books III to VI",
    "JAANUS": "JAANUS, Columbia University, \"tatami\" (mat sizes and thickness)",
    "ADK2013": "Approved Document K (2013), England, stair rise and going, as reproduced by Designing Buildings",
    "AC_06690677PDF": "https://www.ias.ac.in/article/fulltext/pram/077/04/0669-0677",
    "AC_STIFFNESSHTM": "https://environment.uwe.ac.uk/geocal/soilmech/basic/stiffness.htm",
    "ALLSEALSINC_ASTMD1056QUICK": "https://www.allsealsinc.com/ASTM-D1056-Quick-Reference-Guide.html",
    "APLUSBE_64": "https://aplusbe.eu/index.php/p/article/download/35/35/64",
    "ARXIV_191206481": "https://arxiv.org/pdf/1912.06481",
    "ATP_IT_FILES_GETBYID_17294": "https://www.atp.it/files/getbyid/17294",
    "CO_INDEXHTML": "https://www.neg.co.jp/en/products/lx-premium/index.html",
    "DERGIPARK_ORG_TR_TR_DOWNLOAD_ART": "https://dergipark.org.tr/tr/download/article-file/319763",
    "DESIGNERDATA_ACRYLONITRILBU": "https://designerdata.nl/materials/plastics/thermo-plastics/acrylonitril-butadieen-styreen-general-purpose/",
    "DESIGNERDATA_LOWDENSITYPOLY": "https://designerdata.nl/materials/plastics/thermo-plastics/low-density-polyethylene/",
    "DESIGNERDATA_NATURALRUBBER": "https://designerdata.nl/materials/plastics/elastomers/natural-rubber/",
    "DESIGNERDATA_NL_MATERIALS_PLASTI": "https://designerdata.nl/materials/plastics/elastomers/neoprene/",
    "DESIGNERDATA_POLYAMIDE6": "https://designerdata.nl/materials/plastics/thermo-plastics/polyamide-6/",
    "DESIGNERDATA_POLYCARBONATE": "https://designerdata.nl/materials/plastics/thermo-plastics/polycarbonate/",
    "DESIGNERDATA_POLYMETHYLMETH": "https://designerdata.nl/materials/plastics/thermo-plastics/poly(methyl-methacrylate)/",
    "DESIGNERDATA_POLYPROPYLENEC": "https://designerdata.nl/materials/plastics/thermo-plastics/polypropylene-(cop.)/",
    "DESIGNERDATA_POLYVINYLCHLOR": "https://designerdata.nl/materials/plastics/thermo-plastics/polyvinyl-chloride-hard/",
    "DIVA-PORTAL_FULLTEXT01PDF": "https://www.diva-portal.org/smash/get/diva2:9223/FULLTEXT01.pdf",
    "EDU_ART2012_HOSSAI": "https://faculty.kfupm.edu.sa/PET/menamul/Artecal_publeshed/confurence_pup/Art%2012_Hossain%20et%20al%202009_ICMSAO_41-44246.pdf",
    "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI": "https://en.wikipedia.org/wiki/6061_aluminium_alloy",
    "EN_WIKIPEDIA_ORG_WIKI_A36_STEEL": "https://en.wikipedia.org/wiki/A36_steel",
    "EN_WIKIPEDIA_ORG_WIKI_EARTHENWAR": "https://en.wikipedia.org/wiki/Earthenware",
    "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T": "https://en.wikipedia.org/wiki/Fracture_toughness",
    "EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON": "https://en.wikipedia.org/wiki/Gray_iron",
    "EN_WIKIPEDIA_ORG_WIKI_POLYCARBON": "https://en.wikipedia.org/wiki/Polycarbonate",
    "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE": "https://en.wikipedia.org/wiki/Polyethylene_terephthalate",
    "EN_WIKIPEDIA_ORG_WIKI_PORCELAIN_": "https://en.wikipedia.org/wiki/Porcelain_tile",
    "EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST": "https://en.wikipedia.org/wiki/SAE_304_stainless_steel",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T": "https://en.wikipedia.org/wiki/Ultimate_tensile_strength",
    "EN_WIKIPEDIA_ORG_WIKI_WET_STRENG": "https://en.wikipedia.org/wiki/Wet_strength",
    "ENGINEERINGTOOLBOX_COM_FRICTION_": "https://www.engineeringtoolbox.com/friction-coefficients-d_778.html",
    "ENGINEERINGTOOLBOX_COM_YOUNG_MOD": "https://www.engineeringtoolbox.com/young-modulus-d_417.html",
    "FULLER2015": "https://etheses.whiterose.ac.uk/id/eprint/9268/",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U": "https://www.intrans.iastate.edu/wp-content/uploads/2018/08/fpl_gtr190.pdf",
    "JUDGED": "Everyday physical observation of material failure behavior or impact sound character",
    "KASTLITE_COM_BLOGS_BLOG_PLASTIC_": "https://kastlite.com/blogs/blog/plastic-sheet-material-properties-complete-comparison-guide-astm-data",
    "KTU_21906": "https://matsc.ktu.lt/index.php/MatSc/article/view/26340/21906",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS": "https://kunststoff-profi.de/en/materials/tensile-strength-table-plastics/",
    "MDPI_COM_1996_1944_17_7_1650": "https://www.mdpi.com/1996-1944/17/7/1650",
    "MDPI_COM_2076_3417_14_22_10263": "https://www.mdpi.com/2076-3417/14/22/10263",
    "MDPI_COM_2227_9717_7_2_70": "https://www.mdpi.com/2227-9717/7/2/70",
    "MDPI19994907_15_11_2017": "https://www.mdpi.com/1999-4907/15/11/2017",
    "MDPI20711050_17_12_5550": "https://www.mdpi.com/2071-1050/17/12/5550",
    "MDPI20734360_14_1_134": "https://www.mdpi.com/2073-4360/14/1/134",
    "MDPI20755309_10_6_103": "https://www.mdpi.com/2075-5309/10/6/103",
    "MDPI20763417_14_19_8612": "https://www.mdpi.com/2076-3417/14/19/8612",
    "MDPI20763417_15_15_8609": "https://www.mdpi.com/2076-3417/15/15/8609",
    "MDPI20794983_16_5_168": "https://www.mdpi.com/2079-4983/16/5/168",
    "MDPI25716131_4_3_36": "https://www.mdpi.com/2571-6131/4/3/36",
    "MDPI25719408_6_2_72": "https://www.mdpi.com/2571-9408/6/2/72",
    "NCSU_BIORES_13_3_65": "https://bioresources.cnr.ncsu.edu/wp-content/uploads/2018/07/BioRes_13_3_6542_Li_ZWZ_Cushion_Stiffness_Wooden_Seat_Foundation_Sitting_Forces_13926.pdf",
    "NIKKOEBONITE_COM_ENGLISH_SITE_LI": "https://www.nikkoebonite.com/english_site/list_of_characteristics_properties_of_ebonite.html",
    "OPASTPUBLISHERS_STUDYOFTHEMECH": "https://www.opastpublishers.com/download.php?download=open-access-articles/study-of-the-mechanical-behavior-of-papyrus-fiberreinforced-composites.pdf&aid=10050",
    "ORG_2845666": "https://dergipark.org.tr/tr/download/article-file/2845666",
    "ORG_83513": "https://dergipark.org.tr/en/download/article-file/83513",
    "PMC5007013": "https://pmc.ncbi.nlm.nih.gov/articles/PMC5007013/",
    "PMC9907614": "https://pmc.ncbi.nlm.nih.gov/articles/PMC9907614/",
    "PMID26989030": "https://pubmed.ncbi.nlm.nih.gov/26989030/",
    "PMID8823672": "https://pubmed.ncbi.nlm.nih.gov/8823672/",
    "PREMIERFELT_TECHNOLOGYHTML": "https://www.premierfelt.com/technology.html",
    "PROCEEDINGS_CHALLENGINGGLASS_COM": "https://proceedings.challengingglass.com/index.php/cgc/article/download/76/76/687",
    "ROCKMASS_STRENGTH_AND_D": "https://rockmass.net/files/strength_and_deform_values%20.pdf",
    "RPWORLD_COM_D_FILE_P_2020_07_01_": "https://www.rpworld.com/d/file/p/2020/07-01/58c8a9bd66f0c0dcb3704745f7302a3d.pdf",
    "SAIWEIGLASS_PHYSICALPROPER": "https://saiweiglass.com/blog/physical-properties-of-glass/",
    "SMOOTH-ON_TASK2": "https://www.smooth-on.com/products/task-2/",
    "STONE_PHOENIX_COM_EN_KNOWLEDGE_B": "https://www.stone-phoenix.com/en/knowledge-base/astm-c97-water-absorption.html",
    "SYONT_WORDPRESS_COM_WP_CONTENT_U": "https://syont.wordpress.com/wp-content/uploads/2007/05/damping-properties-of-materials.pdf",
    "TEXTILESCHOOL_COM_129_COTTON_FIB": "https://www.textileschool.com/129/cotton-fibers-the-king-of-fibers/",
    "TEXTILESCHOOL_COM_426_NATURAL_PR": "https://www.textileschool.com/426/natural-protein-insect-silk-cocoon-fibres/",
    "TOPSOURCESTONE_COM_ASTM_C97_WATE": "https://topsourcestone.com/astm-c97-water-absorption-natural-stone/",
    "USFELT_SAE_FELT_SPECS": "https://www.usfelt.com/sae_felt_specs.html",
    "VITAFOAM_CM3037PDF": "http://www.vitafoam.rs/wp-content/uploads/CM3037.pdf",
    "WIKIPEDIA_ELASTIC_PROPER": "https://en.wikipedia.org/wiki/Elastic_properties_of_the_elements_(data_page)",
    "WIKIPEDIA_POLYVINYL_CHLO": "https://en.wikipedia.org/wiki/Polyvinyl_chloride",
    "WIKIPEDIA_SHORE_DUROMETE": "https://en.wikipedia.org/wiki/Shore_durometer",
    "WOOD_DATABASE_COM_GABOON_EBONY": "https://www.wood-database.com/gaboon-ebony/",
    "WOOD_DATABASE_COM_PACIFIC_YEW": "https://www.wood-database.com/pacific-yew/"}))

def resolveSource(key, extra=undefined):
    """Citation for a source key, looking in `extra` first; `null` when unknown."""
    if extra is undefined:
        extra = None
    if extra and has_own(extra, key):
        return extra[key]
    return SOURCES[key] if has_own(SOURCES, key) else None

# A number with its spread, provenance class and source key.
def q(value, lo=undefined, hi=undefined, basis=undefined, src=undefined, *_):
    return Obj(value=value, lo=lo, hi=hi, basis=basis, src=src)

def ASSUME(value, lo, hi):
    return q(value, lo, hi, "assumed", "ASSUMED")

# ── 2. Materials ─────────────────────────────────────────────────────────────
def paneTransmission(ior):
    """Fraction of light passed at normal incidence by a clear pane, both faces and all bounces."""
    assertPositive(ior, "ior", "paneTransmission")
    return 2 * ior / (ior * ior + 1)

# Reserved `later` material fields (FIELDS.md, not stored until needed):
# frictionCombine, restitutionCombine, viscosity, flammable, ignition, melting,
# heatCapacity, conductivity, wear.
def mat(family=undefined, density=undefined, roughness=undefined, restitution=undefined, optics=None, props=None):
    return Obj(family=family, density=density, roughness=Obj(lo=roughness[0], hi=roughness[1], basis="assumed",
        src="ASSUMED"), restitution=restitution, ior=optics.ior if optics else None,
        transmission=optics.transmission if optics else None, state=default(get(props, "state"), "solid"),
        fallback=default(get(props, "fallback"), None), modulus=default(get(props, "modulus"), None),
        poisson=default(get(props, "poisson"), None), layerThickness=default(get(props, "layerThickness"), None),
        maxStrain=default(get(props, "maxStrain"), None), recovery=default(get(props, "recovery"), None),
        markStays=default(get(props, "markStays"), None), bendStiffness=default(get(props, "bendStiffness"), None),
        areaMass=default(get(props, "areaMass"), None), strength=default(get(props, "strength"), None),
        strengthKind=default(get(props, "strengthKind"), None), tensile=default(get(props, "tensile"), None),
        toughness=default(get(props, "toughness"), None), strainAtBreak=default(get(props, "strainAtBreak"), None),
        failureMode=default(get(props, "failureMode"), None), lossFactor=default(get(props, "lossFactor"), None),
        soundFamily=default(get(props, "soundFamily"), None), soundKeys=None, waterUptake=default(get(props,
        "waterUptake"), None), wetFriction=default(get(props, "wetFriction"), None), wetStrength=default(get(props,
        "wetStrength"), None), soakTime=default(get(props, "soakTime"), None), dryTime=None)

# Sourced elasticity, confirmed strength/damping/water records, and judged observations (SI units).
def mod(value, lo=undefined, hi=undefined, loadCase=undefined, basis=undefined, src=undefined):
    return Obj(value=value, lo=lo, hi=hi, loadCase=loadCase, basis=basis, src=src)

def obs(value, basis, src):
    return Obj(value=value, basis=basis, src=src)
TISSUE_RHO = q(1040, 950, 1060, "rec", "NISTX")

# Elasticity, bending, confirmed strength/damping/water, and judged observations per MATERIALS key.
MATERIAL_SOFT_PROPS = Obj(oak=Obj(modulus=mod(12200000000, 10000000000, 13700000000, "elastic", "rec", "WOODDB"),
    poisson=q(0.37, 0.37, 0.37, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays=1,
    strength=q(105000000, 105000000, 105000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending",
    toughness=q(410000, 410000, 410000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode=obs("splinters",
    "judged", "JUDGED"), lossFactor=q(0.01, 0.01, 0.01, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"),
    soundFamily=obs("clack", "judged", "JUDGED"), wetFriction=q(0.53, 0.53, 0.53, "calc",
    "ENGINEERINGTOOLBOX_COM_FRICTION_"), wetStrength=q(0.54, 0.54, 0.54, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")),
    walnut=Obj(modulus=mod(11600000000, 10500000000, 12500000000, "elastic", "rec", "WOODDB"), poisson=q(0.495, 0.495,
    0.495, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays=1, strength=q(101000000,
    101000000, 101000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending",
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.65,
    0.65, 0.65, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), beech=Obj(modulus=mod(14300000000, 11900000000,
    15500000000, "elastic", "rec", "WOODDB"), poisson=q(0.4, 0.4, 0.4, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01,
    "est", "WOODDB"), markStays=1, strength=q(103000000, 103000000, 103000000, "rec",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending", failureMode=obs("splinters", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.57, 0.57, 0.57, "calc",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U")), maple=Obj(modulus=mod(12600000000, 11300000000, 13900000000, "elastic", "rec",
    "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est", "FPL2010"),
    strength=q(109000000, 109000000, 109000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending",
    toughness=q(480000, 480000, 480000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode=obs("splinters",
    "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.6, 0.6, 0.6, "calc",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U")), birch=Obj(modulus=mod(13900000000, 12500000000, 15300000000, "elastic", "rec",
    "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est", "FPL2010"),
    strength=q(114000000, 114000000, 114000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending",
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.5,
    0.5, 0.5, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), cherry=Obj(modulus=mod(10300000000, 9270000000, 11300000000,
    "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est",
    "FPL2010"), strength=q(85000000, 85000000, 85000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED"), wetStrength=q(0.65, 0.65, 0.65, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")),
    ashWood=Obj(modulus=mod(12000000000, 10800000000, 13200000000, "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35,
    0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est", "FPL2010"), strength=q(103000000, 103000000, 103000000,
    "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending", failureMode=obs("splinters", "judged",
    "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.64, 0.64, 0.64, "calc",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U")), elm=Obj(modulus=mod(9200000000, 8280000000, 10100000000, "elastic", "rec",
    "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est", "FPL2010"),
    strength=q(81000000, 81000000, 81000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending",
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.62,
    0.62, 0.62, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), mahogany=Obj(modulus=mod(10300000000, 9270000000,
    11300000000, "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01,
    0.01, "est", "FPL2010"), strength=q(79300000, 79300000, 79300000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED"), wetStrength=q(0.78, 0.78, 0.78, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")),
    teak=Obj(modulus=mod(12300000000, 10700000000, 13000000000, "elastic", "rec", "WOODDB"), poisson=q(0.38, 0.38, 0.38,
    "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays=1, strength=q(100700000, 100700000,
    100700000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending", failureMode=obs("splinters",
    "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.79, 0.79, 0.79, "calc",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U")), yew=Obj(modulus=mod(9310000000, 8380000000, 10200000000, "elastic", "rec",
    "WOODDB"), poisson=q(0.35, 0.35, 0.35, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est", "WOODDB"),
    strength=q(104800000, 104800000, 104800000, "rec", "WOOD_DATABASE_COM_PACIFIC_YEW"), strengthKind="bending",
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED")),
    ebony=Obj(modulus=mod(16900000000, 15200000000, 18600000000, "elastic", "rec", "WOODDB"), poisson=q(0.35, 0.35,
    0.35, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est", "WOODDB"), strength=q(158100000, 158100000, 158100000,
    "rec", "WOOD_DATABASE_COM_GABOON_EBONY"), strengthKind="bending", failureMode=obs("splinters", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED")), briar=Obj(fallback="ebony", failureMode=obs("splinters", "judged",
    "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED")), poplar=Obj(modulus=mod(10900000000, 9810000000,
    12000000000, "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01,
    0.01, "est", "FPL2010"), strength=q(70000000, 70000000, 70000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", toughness=q(520000, 520000, 520000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.59,
    0.59, 0.59, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), pine=Obj(modulus=mod(10100000000, 8550000000, 13600000000,
    "elastic", "rec", "WOODDB"), poisson=q(0.33, 0.33, 0.33, "est", "WOODDB"), recovery=q(0.01, 0.01, 0.01, "est",
    "WOODDB"), markStays=1, strength=q(59000000, 59000000, 59000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", toughness=q(250000, 250000, 250000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.58,
    0.58, 0.58, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), spruce=Obj(modulus=mod(10800000000, 9720000000,
    11900000000, "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01,
    0.01, "est", "FPL2010"), strength=q(70000000, 70000000, 70000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", toughness=q(420000, 420000, 420000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.56,
    0.56, 0.56, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")), cedar=Obj(modulus=mod(7700000000, 6930000000, 8470000000,
    "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est",
    "FPL2010"), strength=q(51700000, 51700000, 51700000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"),
    strengthKind="bending", failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED"), wetStrength=q(0.69, 0.69, 0.69, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U")),
    cypress=Obj(modulus=mod(9900000000, 8910000000, 10900000000, "elastic", "rec", "FPL2010"), poisson=q(0.35, 0.35,
    0.35, "est", "FPL2010"), recovery=q(0.01, 0.01, 0.01, "est", "FPL2010"), strength=q(73000000, 73000000, 73000000,
    "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind="bending", failureMode=obs("splinters", "judged",
    "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), wetStrength=q(0.63, 0.63, 0.63, "calc",
    "INTRANS_IASTATE_EDU_WP_CONTENT_U")), bamboo=Obj(modulus=mod(18000000000, 11800000000, 30800000000, "elastic",
    "rec", "MDPI19994907_15_11_2017"), poisson=q(0.34, 0.34, 0.34, "est", "MDPI19994907_15_11_2017"), recovery=q(0.01,
    0.01, 0.01, "est", "MDPI19994907_15_11_2017"), markStays=1, strength=q(290900000, 160200000, 378800000, "rec",
    "MDPI19994907_15_11_2017"), strengthKind="tensile", tensile=q(290900000, 160200000, 378800000, "rec",
    "MDPI19994907_15_11_2017"), failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED")), rattan=Obj(fallback="bamboo", failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("clack",
    "judged", "JUDGED")), cork=Obj(modulus=mod(15000000, 8600000, 27000000, "compression", "rec",
    "MDPI20734360_14_1_134"), poisson=q(0, 0, 0, "est", "MDPI20734360_14_1_134"), layerThickness=q(0.02, 0.02, 0.02,
    "est", "MDPI20734360_14_1_134"), maxStrain=q(0.7, 0.7, 0.7, "est", "MDPI20734360_14_1_134"), recovery=q(2, 2, 2,
    "est", "MDPI20734360_14_1_134"), markStays=0, strength=q(800000, 600000, 1000000, "rec", "MDPI20734360_14_1_134"),
    strengthKind="compressive", failureMode=obs("crumbles", "judged", "JUDGED"), lossFactor=q(0.15, 0.15, 0.15, "calc",
    "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("thud", "judged", "JUDGED")),
    castIron=Obj(modulus=mod(130000000000, 100000000000, 140000000000, "elastic", "rec", "ETBMOD"), poisson=q(0.21,
    0.21, 0.21, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1, strength=q(200000000,
    140000000, 200000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]),
    strengthKind="tensile", tensile=q(200000000, 140000000, 200000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("clack",
    "judged", "JUDGED"), wetFriction=q(0.5, 0.5, 0.5, "calc", "ENGINEERINGTOOLBOX_COM_FRICTION_")),
    wroughtIron=Obj(modulus=mod(200000000000, 190000000000, 211000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"),
    poisson=q(0.29, 0.29, 0.29, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery=q(0.002, 0.002, 0.002, "est",
    "WIKIPEDIA_ELASTIC_PROPER"), markStays=1, strength=q(350000000, 350000000, 350000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(350000000, 350000000, 350000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.0004, 0.0004,
    0.0004, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    steel=Obj(modulus=mod(200000000000, 190000000000, 210000000000, "elastic", "rec", "ETBMOD"), poisson=q(0.3, 0.3,
    0.3, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1, strength=q(475000000,
    400000000, 550000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_A36_STEEL"), strengthKind="tensile", tensile=q(475000000,
    400000000, 550000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_A36_STEEL"), toughness=q(50000000, 50000000, 50000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.00016, 0.00016,
    0.00016, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    stainlessSteel=Obj(modulus=mod(193000000000, 180000000000, 200000000000, "elastic", "rec", "ETBMOD"),
    poisson=q(0.31, 0.31, 0.31, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1,
    strength=q(620000000, 210000000, 1050000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strengthKind="tensile", tensile=q(620000000, 210000000, 1050000000, "rec",
    ["EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strainAtBreak=q(0.7, 0.7, 0.7, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST"), failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("ring", "judged",
    "JUDGED")), brass=Obj(modulus=mod(106000000000, 100000000000, 125000000000, "elastic", "rec", "ETBMOD"),
    poisson=q(0.33, 0.33, 0.33, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1,
    strength=q(375000000, 250000000, 500000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strengthKind="tensile", tensile=q(375000000, 250000000, 500000000, "calc",
    ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), failureMode=obs("bends", "judged",
    "JUDGED"), lossFactor=q(0.0006, 0.0006, 0.0006, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring",
    "judged", "JUDGED")), bronze=Obj(modulus=mod(112000000000, 96000000000, 120000000000, "elastic", "rec", "ETBMOD"),
    poisson=q(0.34, 0.34, 0.34, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1,
    failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("ring", "judged", "JUDGED")),
    copper=Obj(modulus=mod(117000000000, 110000000000, 130000000000, "elastic", "rec", "ETBMOD"), poisson=q(0.34, 0.34,
    0.34, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1, strength=q(220000000,
    210000000, 220000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]),
    strengthKind="tensile", tensile=q(220000000, 210000000, 220000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T",
    "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.002, 0.002,
    0.002, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    aluminium=Obj(modulus=mod(69500000000, 68000000000, 72000000000, "elastic", "rec", "ETBMOD"), poisson=q(0.34, 0.34,
    0.34, "est", "ETBMOD"), recovery=q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays=1, strength=q(207000000,
    110000000, 290000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"]),
    strengthKind="tensile", tensile=q(207000000, 110000000, 290000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD",
    "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"]), toughness=q(21000000, 21000000, 21000000, "calc",
    "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), strainAtBreak=q(0.185, 0.185, 0.185, "calc",
    "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.0001, 0.0001,
    0.0001, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    silver=Obj(modulus=mod(83000000000, 72000000000, 83000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"),
    poisson=q(0.37, 0.37, 0.37, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery=q(0.002, 0.002, 0.002, "est",
    "WIKIPEDIA_ELASTIC_PROPER"), markStays=1, strength=q(170000000, 170000000, 170000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(170000000, 170000000, 170000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.0004, 0.0004,
    0.0004, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    gold=Obj(modulus=mod(78000000000, 74000000000, 79000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"),
    poisson=q(0.44, 0.44, 0.44, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery=q(0.002, 0.002, 0.002, "est",
    "WIKIPEDIA_ELASTIC_PROPER"), markStays=1, strength=q(100000000, 100000000, 100000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(100000000, 100000000, 100000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.0003, 0.0003,
    0.0003, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    lead=Obj(modulus=mod(14000000000, 13000000000, 16000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"),
    poisson=q(0.44, 0.44, 0.44, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery=q(0.005, 0.005, 0.005, "est",
    "WIKIPEDIA_ELASTIC_PROPER"), markStays=1, strength=q(12000000, 12000000, 12000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(12000000, 12000000, 12000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("dents", "judged", "JUDGED"), lossFactor=q(0.02, 0.02, 0.02,
    "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("thud", "judged", "JUDGED")),
    zinc=Obj(modulus=mod(83000000000, 74700000000, 91300000000, "elastic", "rec", "ETBMOD"), poisson=q(0.25, 0.25, 0.25,
    "est", "ETBMOD"), recovery=q(0.01, 0.01, 0.01, "est", "ETBMOD"), strength=q(300000000, 200000000, 400000000, "calc",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(300000000, 200000000, 400000000, "calc",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("bends", "judged", "JUDGED"), lossFactor=q(0.0003, 0.0003,
    0.0003, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    marble=Obj(modulus=mod(63000000000, 50000000000, 71000000000, "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"),
    poisson=q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery=q(0.005, 0.005, 0.005, "est",
    "ROCKMASS_STRENGTH_AND_D"), markStays=0, strength=q(133000000, 66000000, 133000000, "rec",
    "ROCKMASS_STRENGTH_AND_D"), strengthKind="compressive", failureMode=obs("shatters", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED"), waterUptake=q(0.002, 0.002, 0.002, "rec",
    "TOPSOURCESTONE_COM_ASTM_C97_WATE")), granite=Obj(modulus=mod(50000000000, 42000000000, 70000000000, "elastic",
    "rec", "ROCKMASS_STRENGTH_AND_D"), poisson=q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery=q(0.005,
    0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays=0, strength=q(154000000, 154000000, 169000000, "rec",
    "ROCKMASS_STRENGTH_AND_D"), strengthKind="compressive", failureMode=obs("shatters", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED"), waterUptake=q(0.0021, 0.0021, 0.0021, "rec",
    "STONE_PHOENIX_COM_EN_KNOWLEDGE_B")), limestone=Obj(modulus=mod(47000000000, 20000000000, 71000000000, "elastic",
    "rec", "ROCKMASS_STRENGTH_AND_D"), poisson=q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery=q(0.005,
    0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays=1, strength=q(107000000, 74000000, 107000000, "rec",
    "ROCKMASS_STRENGTH_AND_D"), strengthKind="compressive", failureMode=obs("crumbles", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED")), sandstone=Obj(modulus=mod(28000000000, 10000000000, 50000000000,
    "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"), poisson=q(0.2, 0.2, 0.2, "est", "ROCKMASS_STRENGTH_AND_D"),
    recovery=q(0.005, 0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays=1, strength=q(109000000, 109000000,
    147000000, "rec", "ROCKMASS_STRENGTH_AND_D"), strengthKind="compressive", toughness=q(340000, 340000, 340000,
    "calc", "MDPI_COM_2227_9717_7_2_70"), failureMode=obs("crumbles", "judged", "JUDGED"), soundFamily=obs("clack",
    "judged", "JUDGED"), wetStrength=q(0.71, 0.71, 0.71, "calc", "MDPI_COM_2227_9717_7_2_70")),
    slateStone=Obj(modulus=mod(30000000000, 10000000000, 60000000000, "elastic", "est", "MDPI20763417_15_15_8609"),
    poisson=q(0.26, 0.26, 0.26, "est", "MDPI20763417_15_15_8609"), recovery=q(0.005, 0.005, 0.005, "est",
    "MDPI20763417_15_15_8609"), markStays=0, strength=q(50400000, 21200000, 50400000, "rec", "MDPI20763417_15_15_8609"),
    strengthKind="compressive", failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED"), waterUptake=q(0.008, 0.008, 0.008, "calc", "TOPSOURCESTONE_COM_ASTM_C97_WATE")),
    alabaster=Obj(fallback="marble", failureMode=obs("crumbles", "judged", "JUDGED"), soundFamily=obs("clack", "judged",
    "JUDGED")), brick=Obj(modulus=mod(15000000000, 9800000000, 25000000000, "elastic", "rec", "MDPI20755309_10_6_103"),
    poisson=q(0.2, 0.2, 0.2, "est", "MDPI20755309_10_6_103"), recovery=q(0.005, 0.005, 0.005, "est",
    "MDPI20755309_10_6_103"), markStays=1, strength=q(14500000, 14500000, 14500000, "rec", "MDPI20755309_10_6_103"),
    strengthKind="compressive", failureMode=obs("crumbles", "judged", "JUDGED"), lossFactor=q(0.015, 0.015, 0.015,
    "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("clack", "judged", "JUDGED")),
    concrete=Obj(modulus=mod(25000000000, 17000000000, 30000000000, "elastic", "rec", "ETBMOD"), poisson=q(0.18, 0.18,
    0.18, "est", "ETBMOD"), recovery=q(0.005, 0.005, 0.005, "est", "ETBMOD"), markStays=0, strength=q(30000000,
    20000000, 40000000, "calc", ["APLUSBE_64", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]), strengthKind="compressive",
    toughness=q(800000, 800000, 800000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode=obs("crumbles",
    "judged", "JUDGED"), lossFactor=q(0.006, 0.006, 0.006, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"),
    soundFamily=obs("clack", "judged", "JUDGED"), wetFriction=q(0.83, 0.83, 0.83, "calc",
    "ENGINEERINGTOOLBOX_COM_FRICTION_")), plaster=Obj(modulus=mod(2650000000, 1200000000, 4000000000, "elastic", "rec",
    "MDPI20763417_14_19_8612"), poisson=q(0.2, 0.2, 0.2, "est", "MDPI20763417_14_19_8612"), layerThickness=q(0.0125,
    0.0125, 0.0125, "est", "MDPI20763417_14_19_8612"), recovery=q(0.005, 0.005, 0.005, "est",
    "MDPI20763417_14_19_8612"), markStays=1, strength=q(3300000, 3300000, 3300000, "rec", "MDPI20763417_14_19_8612"),
    strengthKind="compressive", failureMode=obs("crumbles", "judged", "JUDGED"), lossFactor=q(0.035, 0.035, 0.035,
    "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("thud", "judged", "JUDGED")),
    porcelain=Obj(modulus=mod(70000000000, 57000000000, 90000000000, "elastic", "rec", "MDPI25716131_4_3_36"),
    poisson=q(0.22, 0.22, 0.22, "est", "MDPI25716131_4_3_36"), recovery=q(0.005, 0.005, 0.005, "est",
    "MDPI25716131_4_3_36"), markStays=0, strength=q(83000000, 83000000, 83000000, "rec", "MDPI25716131_4_3_36"),
    strengthKind="bending", failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("ring", "judged",
    "JUDGED"), waterUptake=q(0.005, 0.005, 0.005, "rec", "EN_WIKIPEDIA_ORG_WIKI_PORCELAIN_")),
    stoneware=Obj(modulus=mod(63000000000, 57000000000, 69000000000, "elastic", "rec", "MDPI25716131_4_3_36"),
    poisson=q(0.22, 0.22, 0.22, "est", "MDPI25716131_4_3_36"), recovery=q(0.01, 0.01, 0.01, "est",
    "MDPI25716131_4_3_36"), failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click", "judged",
    "JUDGED")), earthenware=Obj(modulus=mod(24000000000, 14200000000, 40000000000, "elastic", "rec", "ORG_83513"),
    poisson=q(0.22, 0.22, 0.22, "est", "ORG_83513"), recovery=q(0.005, 0.005, 0.005, "est", "ORG_83513"), markStays=0,
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.065,
    0.065, 0.065, "calc", "EN_WIKIPEDIA_ORG_WIKI_EARTHENWAR")), fritware=Obj(fallback="earthenware",
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED")),
    clay=Obj(modulus=mod(1500000, 200000, 5000000, "finger press", "rec", "AC_STIFFNESSHTM"), poisson=q(0.41, 0.41,
    0.41, "est", "AC_STIFFNESSHTM"), maxStrain=q(0.8, 0.8, 0.8, "est", "AC_STIFFNESSHTM"), markStays=1,
    failureMode=obs("dents", "judged", "JUDGED"), soundFamily=obs("thud", "judged", "JUDGED")),
    meerschaum=Obj(fallback="earthenware", strength=q(590000, 590000, 590000, "rec",
    "DERGIPARK_ORG_TR_TR_DOWNLOAD_ART"), strengthKind="compressive", failureMode=obs("crumbles", "judged", "JUDGED"),
    soundFamily=obs("clack", "judged", "JUDGED"), waterUptake=q(0.425, 0.425, 0.425, "calc",
    "DERGIPARK_ORG_TR_TR_DOWNLOAD_ART")), sodaGlass=Obj(modulus=mod(71000000000, 50000000000, 75000000000, "elastic",
    "rec", "SAIWEIGLASS_PHYSICALPROPER"), poisson=q(0.22, 0.22, 0.22, "est", "SAIWEIGLASS_PHYSICALPROPER"),
    recovery=q(0.005, 0.005, 0.005, "est", "SAIWEIGLASS_PHYSICALPROPER"), markStays=0, strength=q(58000000, 35000000,
    100000000, "rec", "PROCEEDINGS_CHALLENGINGGLASS_COM"), strengthKind="bending", toughness=q(750000, 750000, 750000,
    "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode=obs("shatters", "judged", "JUDGED"), lossFactor=q(0.0013,
    0.0013, 0.0013, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("ring", "judged", "JUDGED")),
    leadGlass=Obj(modulus=mod(63000000000, 56000000000, 65000000000, "elastic", "spec", "CO_INDEXHTML"), poisson=q(0.24,
    0.24, 0.24, "est", "CO_INDEXHTML"), recovery=q(0.005, 0.005, 0.005, "est", "CO_INDEXHTML"), markStays=0,
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("ring", "judged", "JUDGED")),
    borosilicateGlass=Obj(modulus=mod(70000000000, 50000000000, 90000000000, "elastic", "rec", "ETBMOD"),
    poisson=q(0.22, 0.22, 0.22, "est", "ETBMOD"), recovery=q(0.01, 0.01, 0.01, "est", "ETBMOD"),
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("ring", "judged", "JUDGED")),
    leather=Obj(modulus=mod(45000000, 15000000, 72000000, "elastic", "rec", "MIHAI2022"), poisson=q(0.495, 0.495, 0.495,
    "est", "MIHAI2022"), layerThickness=q(0.0013, 0.0013, 0.0013, "est", "MIHAI2022"), maxStrain=q(0.12, 0.12, 0.12,
    "est", "MIHAI2022"), recovery=q(0.5, 0.5, 0.5, "est", "MIHAI2022"), markStays=0.5, bendStiffness=q(0.00006, 0.00006,
    0.00006, "rec", "MIHAI2022"), areaMass=q(1.1, 1.1, 1.1, "rec", "MIHAI2022"), strength=q(25390000, 25390000,
    25390000, "rec", "MDPI_COM_2076_3417_14_22_10263"), strengthKind="tensile", tensile=q(25390000, 25390000, 25390000,
    "rec", "MDPI_COM_2076_3417_14_22_10263"), strainAtBreak=q(0.798, 0.798, 0.798, "rec",
    "MDPI_COM_2076_3417_14_22_10263"), failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("slap", "judged",
    "JUDGED")), parchment=Obj(modulus=mod(1200000000, 300000000, 2500000000, "elastic", "est", "MDPI25719408_6_2_72"),
    poisson=q(0.35, 0.35, 0.35, "est", "MDPI25719408_6_2_72"), layerThickness=q(0.0002, 0.0002, 0.0002, "est",
    "MDPI25719408_6_2_72"), recovery=q(0.2, 0.2, 0.2, "est", "MDPI25719408_6_2_72"), markStays=0.5,
    bendStiffness=q(0.0008, 0.0008, 0.0008, "calc", "MDPI25719408_6_2_72"), areaMass=q(0.22, 0.22, 0.22, "calc",
    "MDPI25719408_6_2_72"), failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("crackle", "judged",
    "JUDGED")), wool=Obj(modulus=mod(35000, 18000, 60000, "compression", "calc", "AC_06690677PDF"), poisson=q(0.25,
    0.25, 0.25, "est", "AC_06690677PDF"), layerThickness=q(0.00065, 0.00065, 0.00065, "est", "AC_06690677PDF"),
    maxStrain=q(0.5, 0.5, 0.5, "est", "AC_06690677PDF"), recovery=q(0.2, 0.2, 0.2, "est", "AC_06690677PDF"),
    markStays=0, bendStiffness=q(0.0000067, 0.0000067, 0.0000067, "rec", "AC_06690677PDF"), areaMass=q(0.162, 0.162,
    0.162, "rec", "AC_06690677PDF"), strainAtBreak=q(0.325, 0.325, 0.325, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB"),
    failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("rustle", "judged", "JUDGED")),
    felt=Obj(modulus=mod(140000, 40000, 350000, "compression", "spec", "PREMIERFELT_TECHNOLOGYHTML"), poisson=q(0.1,
    0.1, 0.1, "est", "PREMIERFELT_TECHNOLOGYHTML"), layerThickness=q(0.025, 0.025, 0.025, "est",
    "PREMIERFELT_TECHNOLOGYHTML"), maxStrain=q(0.45, 0.45, 0.45, "est", "PREMIERFELT_TECHNOLOGYHTML"), recovery=q(0.2,
    0.2, 0.2, "est", "PREMIERFELT_TECHNOLOGYHTML"), markStays=0, strength=q(1380000, 520000, 1550000, "spec",
    "USFELT_SAE_FELT_SPECS"), strengthKind="tensile", tensile=q(1380000, 520000, 1550000, "spec",
    "USFELT_SAE_FELT_SPECS"), failureMode=obs("tears", "judged", "JUDGED"), lossFactor=q(0.06, 0.06, 0.06, "rec",
    "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("thud", "judged", "JUDGED")), linen=Obj(modulus=mod(22000,
    10800, 55000, "compression", "calc", "KTU_21906"), poisson=q(0.2, 0.2, 0.2, "est", "KTU_21906"),
    layerThickness=q(0.00049, 0.00049, 0.00049, "est", "KTU_21906"), maxStrain=q(0.45, 0.45, 0.45, "est", "KTU_21906"),
    recovery=q(0.6, 0.6, 0.6, "est", "KTU_21906"), markStays=1, bendStiffness=q(0.0000195, 0.0000195, 0.0000195, "rec",
    "KTU_21906"), areaMass=q(0.165, 0.165, 0.165, "rec", "KTU_21906"), strainAtBreak=q(0.022, 0.022, 0.022, "calc",
    "TEXTILESCHOOL_COM_129_COTTON_FIB"), failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("rustle",
    "judged", "JUDGED"), waterUptake=q(1.9, 1.9, 1.9, "calc", "MDPI_COM_1996_1944_17_7_1650"), soakTime=q(4.2, 4.2, 4.2,
    "rec", "MDPI_COM_1996_1944_17_7_1650")), cotton=Obj(modulus=mod(20000, 7600, 50000, "compression", "calc",
    "ORG_2845666"), poisson=q(0.25, 0.25, 0.25, "est", "ORG_2845666"), layerThickness=q(0.00035, 0.00035, 0.00035,
    "est", "ORG_2845666"), maxStrain=q(0.45, 0.45, 0.45, "est", "ORG_2845666"), recovery=q(0.3, 0.3, 0.3, "est",
    "ORG_2845666"), markStays=0.5, bendStiffness=q(0.000011, 0.000011, 0.000011, "est", "ORG_2845666"), areaMass=q(0.12,
    0.12, 0.12, "est", "ORG_2845666"), strainAtBreak=q(0.07, 0.07, 0.07, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB"),
    failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("rustle", "judged", "JUDGED"), wetStrength=q(1.17,
    1.17, 1.17, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB")), silk=Obj(modulus=mod(25000, 10000, 60000, "compression",
    "est", "MDPI20711050_17_12_5550"), poisson=q(0.25, 0.25, 0.25, "est", "MDPI20711050_17_12_5550"),
    layerThickness=q(0.00018, 0.00018, 0.00018, "est", "MDPI20711050_17_12_5550"), maxStrain=q(0.35, 0.35, 0.35, "est",
    "MDPI20711050_17_12_5550"), recovery=q(0.2, 0.2, 0.2, "est", "MDPI20711050_17_12_5550"), markStays=0,
    bendStiffness=q(0.000002, 0.000002, 0.000002, "est", "MDPI20711050_17_12_5550"), areaMass=q(0.084, 0.084, 0.084,
    "est", "MDPI20711050_17_12_5550"), strength=q(500000000, 500000000, 500000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(500000000, 500000000, 500000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("rustle",
    "judged", "JUDGED"), wetStrength=q(0.8, 0.8, 0.8, "rec", "TEXTILESCHOOL_COM_426_NATURAL_PR")),
    velvet=Obj(modulus=mod(34000, 18000, 65000, "compression", "calc", "ORG_2845666"), poisson=q(0.2, 0.2, 0.2, "est",
    "ORG_2845666"), layerThickness=q(0.0015, 0.0015, 0.0015, "est", "ORG_2845666"), maxStrain=q(0.45, 0.45, 0.45, "est",
    "ORG_2845666"), recovery=q(0.3, 0.3, 0.3, "est", "ORG_2845666"), markStays=0.5, failureMode=obs("tears", "judged",
    "JUDGED"), soundFamily=obs("rustle", "judged", "JUDGED")), paper=Obj(modulus=mod(50000000, 15000000, 150000000,
    "compression", "rec", "DIVA-PORTAL_FULLTEXT01PDF"), poisson=q(0.01, 0.01, 0.01, "est", "DIVA-PORTAL_FULLTEXT01PDF"),
    layerThickness=q(0.0001, 0.0001, 0.0001, "est", "DIVA-PORTAL_FULLTEXT01PDF"), maxStrain=q(0.3, 0.3, 0.3, "est",
    "DIVA-PORTAL_FULLTEXT01PDF"), recovery=q(0.1, 0.1, 0.1, "est", "DIVA-PORTAL_FULLTEXT01PDF"), markStays=1,
    bendStiffness=q(0.00029, 0.00029, 0.00029, "calc", "DIVA-PORTAL_FULLTEXT01PDF"), areaMass=q(0.08, 0.08, 0.08,
    "calc", "DIVA-PORTAL_FULLTEXT01PDF"), strength=q(30000000, 15000000, 80000000, "calc", "APLUSBE_64"),
    strengthKind="tensile", tensile=q(30000000, 15000000, 80000000, "calc", "APLUSBE_64"), strainAtBreak=q(0.02, 0.02,
    0.02, "calc", "APLUSBE_64"), failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("rustle", "judged",
    "JUDGED"), wetStrength=q(0.1, 0.1, 0.1, "rec", "EN_WIKIPEDIA_ORG_WIKI_WET_STRENG")),
    cardboard=Obj(modulus=mod(3500000000, 1600000000, 6000000000, "elastic", "rec", "APLUSBE_64"), poisson=q(0.25, 0.25,
    0.25, "est", "APLUSBE_64"), layerThickness=q(0.001, 0.001, 0.001, "est", "APLUSBE_64"), recovery=q(0.05, 0.05, 0.05,
    "est", "APLUSBE_64"), markStays=1, bendStiffness=q(0.29, 0.29, 0.29, "calc", "APLUSBE_64"), areaMass=q(0.7, 0.7,
    0.7, "calc", "APLUSBE_64"), strength=q(27100000, 13500000, 27100000, "rec", "APLUSBE_64"), strengthKind="tensile",
    tensile=q(27100000, 13500000, 27100000, "rec", "APLUSBE_64"), failureMode=obs("tears", "judged", "JUDGED"),
    soundFamily=obs("thud", "judged", "JUDGED")), papyrus=Obj(modulus=mod(149000000, 100000000, 500000000, "elastic",
    "rec", "OPASTPUBLISHERS_STUDYOFTHEMECH"), poisson=q(0.25, 0.25, 0.25, "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"),
    layerThickness=q(0.00035, 0.00035, 0.00035, "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"), recovery=q(0.1, 0.1, 0.1,
    "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"), markStays=1, bendStiffness=q(0.00053, 0.00053, 0.00053, "calc",
    "OPASTPUBLISHERS_STUDYOFTHEMECH"), areaMass=q(0.21, 0.21, 0.21, "calc", "OPASTPUBLISHERS_STUDYOFTHEMECH"),
    failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("crackle", "judged", "JUDGED")),
    acrylic=Obj(modulus=mod(3200000000, 2400000000, 3400000000, "elastic", "spec", "DESIGNERDATA_POLYMETHYLMETH"),
    poisson=q(0.37, 0.37, 0.37, "est", "DESIGNERDATA_POLYMETHYLMETH"), maxStrain=q(0.02, 0.02, 0.02, "est",
    "DESIGNERDATA_POLYMETHYLMETH"), recovery=q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYMETHYLMETH"), markStays=0,
    strength=q(59000000, 48000000, 70000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile",
    tensile=q(59000000, 48000000, 70000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), toughness=q(1150000, 1150000,
    1150000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), strainAtBreak=q(0.055, 0.055, 0.055, "spec",
    "ATP_IT_FILES_GETBYID_17294"), failureMode=obs("shatters", "judged", "JUDGED"), lossFactor=q(0.03, 0.03, 0.03,
    "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.003,
    0.003, 0.003, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_")), polycarbonate=Obj(modulus=mod(2400000000, 2200000000,
    2600000000, "elastic", "spec", "DESIGNERDATA_POLYCARBONATE"), poisson=q(0.37, 0.37, 0.37, "est",
    "DESIGNERDATA_POLYCARBONATE"), maxStrain=q(0.04, 0.04, 0.04, "est", "DESIGNERDATA_POLYCARBONATE"), recovery=q(0.02,
    0.02, 0.02, "est", "DESIGNERDATA_POLYCARBONATE"), markStays=0.5, strength=q(65000000, 55000000, 75000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(65000000, 55000000, 75000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak=q(1.15, 1.15, 1.15, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYCARBON"),
    failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.0015,
    0.0015, 0.0015, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_")), pet=Obj(modulus=mod(2700000000, 2000000000,
    3500000000, "elastic", "spec", "ETBMOD"), poisson=q(0.38, 0.38, 0.38, "est", "ETBMOD"), maxStrain=q(0.04, 0.04,
    0.04, "est", "ETBMOD"), recovery=q(0.02, 0.02, 0.02, "est", "ETBMOD"), markStays=0.5, strength=q(65000000, 55000000,
    75000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE"), strengthKind="tensile", tensile=q(65000000, 55000000,
    75000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE"), failureMode=obs("bends", "judged", "JUDGED"),
    soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.0016, 0.0016, 0.0016, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE")), polypropylene=Obj(modulus=mod(1500000000, 1050000000, 2000000000, "elastic",
    "spec", "DESIGNERDATA_POLYPROPYLENEC"), poisson=q(0.41, 0.41, 0.41, "est", "DESIGNERDATA_POLYPROPYLENEC"),
    maxStrain=q(0.05, 0.05, 0.05, "est", "DESIGNERDATA_POLYPROPYLENEC"), recovery=q(0.05, 0.05, 0.05, "est",
    "DESIGNERDATA_POLYPROPYLENEC"), markStays=0.5, strength=q(35000000, 30000000, 40000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(35000000, 30000000, 40000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak=q(0.5, 0.5, 0.5, "spec", "DESIGNERDATA_POLYPROPYLENEC"),
    failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("clack", "judged", "JUDGED"), waterUptake=q(0.0001,
    0.0001, 0.0001, "spec", "RPWORLD_COM_D_FILE_P_2020_07_01_")), polyethylene=Obj(modulus=mod(175000000, 110000000,
    450000000, "elastic", "spec", "DESIGNERDATA_LOWDENSITYPOLY"), poisson=q(0.42, 0.42, 0.42, "est",
    "DESIGNERDATA_LOWDENSITYPOLY"), maxStrain=q(0.08, 0.08, 0.08, "est", "DESIGNERDATA_LOWDENSITYPOLY"), recovery=q(0.1,
    0.1, 0.1, "est", "DESIGNERDATA_LOWDENSITYPOLY"), markStays=0.5, strength=q(30000000, 8000000, 38000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(30000000, 8000000, 38000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("clack",
    "judged", "JUDGED"), waterUptake=q(0.0001, 0.0001, 0.0001, "spec", "RPWORLD_COM_D_FILE_P_2020_07_01_")),
    polystyrene=Obj(modulus=mod(3250000000, 3000000000, 3500000000, "elastic", "rec", "ETBMOD"), poisson=q(0.35, 0.35,
    0.35, "est", "ETBMOD"), recovery=q(0.01, 0.01, 0.01, "est", "ETBMOD"), strength=q(50000000, 40000000, 60000000,
    "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(50000000, 40000000, 60000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), toughness=q(900000, 900000, 900000, "calc",
    "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click",
    "judged", "JUDGED")), abs=Obj(modulus=mod(2400000000, 1400000000, 3100000000, "elastic", "spec",
    "DESIGNERDATA_ACRYLONITRILBU"), poisson=q(0.37, 0.37, 0.37, "est", "DESIGNERDATA_ACRYLONITRILBU"), maxStrain=q(0.03,
    0.03, 0.03, "est", "DESIGNERDATA_ACRYLONITRILBU"), recovery=q(0.02, 0.02, 0.02, "est",
    "DESIGNERDATA_ACRYLONITRILBU"), markStays=0.5, strength=q(43000000, 41000000, 45000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(43000000, 41000000, 45000000, "spec",
    "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak=q(0.25, 0.25, 0.25, "spec", "DESIGNERDATA_ACRYLONITRILBU"),
    failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.003,
    0.003, 0.003, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_")), pvc=Obj(modulus=mod(3300000000, 2400000000, 4100000000,
    "elastic", "spec", "DESIGNERDATA_POLYVINYLCHLOR"), poisson=q(0.38, 0.38, 0.38, "est",
    "DESIGNERDATA_POLYVINYLCHLOR"), maxStrain=q(0.03, 0.03, 0.03, "est", "DESIGNERDATA_POLYVINYLCHLOR"),
    recovery=q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYVINYLCHLOR"), markStays=0.5, strength=q(52000000, 45000000,
    60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile", tensile=q(52000000, 45000000,
    60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak=q(0.3, 0.3, 0.3, "calc",
    "WIKIPEDIA_POLYVINYL_CHLO"), failureMode=obs("bends", "judged", "JUDGED"), soundFamily=obs("click", "judged",
    "JUDGED"), waterUptake=q(0.0005, 0.0005, 0.0005, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_")),
    nylon=Obj(modulus=mod(2500000000, 1200000000, 3500000000, "elastic", "spec", "DESIGNERDATA_POLYAMIDE6"),
    poisson=q(0.39, 0.39, 0.39, "est", "DESIGNERDATA_POLYAMIDE6"), maxStrain=q(0.05, 0.05, 0.05, "est",
    "DESIGNERDATA_POLYAMIDE6"), recovery=q(0.03, 0.03, 0.03, "est", "DESIGNERDATA_POLYAMIDE6"), markStays=0.5,
    strength=q(85000000, 70000000, 90000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind="tensile",
    tensile=q(85000000, 70000000, 90000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), failureMode=obs("bends",
    "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED"), waterUptake=q(0.09, 0.09, 0.09, "spec",
    "RPWORLD_COM_D_FILE_P_2020_07_01_")), bakelite=Obj(fallback="ebonite", failureMode=obs("shatters", "judged",
    "JUDGED"), soundFamily=obs("click", "judged", "JUDGED")), ebonite=Obj(modulus=mod(2500000000, 1500000000,
    3500000000, "elastic", "est", "SMOOTH-ON_TASK2"), poisson=q(0.38, 0.38, 0.38, "est", "SMOOTH-ON_TASK2"),
    maxStrain=q(0.04, 0.04, 0.04, "est", "SMOOTH-ON_TASK2"), recovery=q(0.02, 0.02, 0.02, "est", "SMOOTH-ON_TASK2"),
    markStays=0.5, strength=q(63700000, 58800000, 68600000, "calc", "NIKKOEBONITE_COM_ENGLISH_SITE_LI"),
    strengthKind="tensile", tensile=q(63700000, 58800000, 68600000, "calc", "NIKKOEBONITE_COM_ENGLISH_SITE_LI"),
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED")),
    celluloid=Obj(fallback="abs", strength=q(50000000, 50000000, 50000000, "rec", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"),
    strengthKind="tensile", tensile=q(50000000, 50000000, 50000000, "rec", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"),
    failureMode=obs("shatters", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED")),
    polyurethaneFoam=Obj(modulus=mod(11000, 8000, 22000, "compression", "calc", "VITAFOAM_CM3037PDF"), poisson=q(0.2,
    0.2, 0.2, "est", "VITAFOAM_CM3037PDF"), layerThickness=q(0.1, 0.1, 0.1, "est", "VITAFOAM_CM3037PDF"),
    maxStrain=q(0.7, 0.7, 0.7, "est", "VITAFOAM_CM3037PDF"), recovery=q(0.3, 0.3, 0.3, "est", "VITAFOAM_CM3037PDF"),
    markStays=0, failureMode=obs("tears", "judged", "JUDGED"), soundFamily=obs("silent", "judged", "JUDGED")),
    down=Obj(modulus=mod(1000, 150, 3500, "compression", "est", "FULLER2015"), poisson=q(0.05, 0.05, 0.05, "est",
    "FULLER2015"), layerThickness=q(0.14, 0.14, 0.14, "est", "FULLER2015"), maxStrain=q(0.88, 0.88, 0.88, "est",
    "FULLER2015"), markStays=1), upholstery=Obj(modulus=mod(8200, 5050, 13900, "sitting person", "est",
    "NCSU_BIORES_13_3_65"), poisson=q(0.2, 0.2, 0.2, "est", "NCSU_BIORES_13_3_65"), layerThickness=q(0.16, 0.16, 0.16,
    "est", "NCSU_BIORES_13_3_65"), maxStrain=q(0.68, 0.68, 0.68, "est", "NCSU_BIORES_13_3_65"), recovery=q(0.25, 0.25,
    0.25, "est", "NCSU_BIORES_13_3_65"), markStays=0), rubber=Obj(modulus=mod(2460000, 2000000, 3400000, "elastic",
    "calc", "WIKIPEDIA_SHORE_DUROMETE"), poisson=q(0.49, 0.49, 0.49, "est", "WIKIPEDIA_SHORE_DUROMETE"),
    maxStrain=q(0.4, 0.4, 0.4, "est", "WIKIPEDIA_SHORE_DUROMETE"), recovery=q(0.05, 0.05, 0.05, "est",
    "WIKIPEDIA_SHORE_DUROMETE"), markStays=0, strength=q(16000000, 8500000, 16700000, "rec",
    ["DESIGNERDATA_NATURALRUBBER", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "DESIGNERDATA_NL_MATERIALS_PLASTI"]),
    strengthKind="tensile", tensile=q(16000000, 8500000, 16700000, "rec", ["DESIGNERDATA_NATURALRUBBER",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "DESIGNERDATA_NL_MATERIALS_PLASTI"]), strainAtBreak=q(5.1, 5.1, 5.1, "spec",
    "DESIGNERDATA_NL_MATERIALS_PLASTI"), failureMode=obs("stretches", "judged", "JUDGED"), lossFactor=q(0.1, 0.1, 0.1,
    "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily=obs("thud", "judged", "JUDGED")),
    rubberFoam=Obj(modulus=mod(180000, 60000, 360000, "compression", "calc", "ALLSEALSINC_ASTMD1056QUICK"),
    poisson=q(0.2, 0.2, 0.2, "est", "ALLSEALSINC_ASTMD1056QUICK"), layerThickness=q(0.006, 0.006, 0.006, "est",
    "ALLSEALSINC_ASTMD1056QUICK"), maxStrain=q(0.65, 0.65, 0.65, "est", "ALLSEALSINC_ASTMD1056QUICK"), recovery=q(0.15,
    0.15, 0.15, "est", "ALLSEALSINC_ASTMD1056QUICK"), markStays=0, failureMode=obs("tears", "judged", "JUDGED"),
    soundFamily=obs("thud", "judged", "JUDGED")), paraffin=Obj(modulus=mod(55700000, 6400000, 150000000, "indentation",
    "rec", "EDU_ART2012_HOSSAI"), poisson=q(0.38, 0.38, 0.38, "est", "EDU_ART2012_HOSSAI"), maxStrain=q(0.2, 0.2, 0.2,
    "est", "EDU_ART2012_HOSSAI"), markStays=1, strength=q(658000, 658000, 658000, "rec", "EDU_ART2012_HOSSAI"),
    strengthKind="compressive", failureMode=obs("dents", "judged", "JUDGED"), soundFamily=obs("thud", "judged",
    "JUDGED")), beeswax=Obj(modulus=mod(39000000, 20000000, 255000000, "indentation", "rec", "EDU_ART2012_HOSSAI"),
    poisson=q(0.4, 0.4, 0.4, "est", "EDU_ART2012_HOSSAI"), maxStrain=q(0.2, 0.2, 0.2, "est", "EDU_ART2012_HOSSAI"),
    markStays=1, strength=q(527000, 527000, 527000, "rec", "EDU_ART2012_HOSSAI"), strengthKind="compressive",
    failureMode=obs("dents", "judged", "JUDGED"), soundFamily=obs("thud", "judged", "JUDGED")),
    tallow=Obj(fallback="beeswax", failureMode=obs("dents", "judged", "JUDGED"), soundFamily=obs("thud", "judged",
    "JUDGED")), ivory=Obj(modulus=mod(12500000000, 10000000000, 15000000000, "elastic", "rec", "ARXIV_191206481"),
    poisson=q(0.3, 0.3, 0.3, "est", "ARXIV_191206481"), recovery=q(0.01, 0.01, 0.01, "est", "ARXIV_191206481"),
    markStays=1, failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("click", "judged", "JUDGED"),
    waterUptake=q(0.28, 0.28, 0.28, "rec", "ARXIV_191206481")), bone=Obj(modulus=mod(18000000000, 10000000000,
    30000000000, "elastic", "rec", "MDPI20794983_16_5_168"), poisson=q(0.3, 0.3, 0.3, "est", "MDPI20794983_16_5_168"),
    maxStrain=q(0.02, 0.02, 0.02, "est", "MDPI20794983_16_5_168"), recovery=q(0.01, 0.01, 0.01, "est",
    "MDPI20794983_16_5_168"), markStays=0, strength=q(130000000, 130000000, 130000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind="tensile", tensile=q(130000000, 130000000, 130000000, "rec",
    "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode=obs("splinters", "judged", "JUDGED"), soundFamily=obs("click",
    "judged", "JUDGED")), amberResin=Obj(fallback="acrylic", failureMode=obs("shatters", "judged", "JUDGED"),
    soundFamily=obs("click", "judged", "JUDGED")), charcoal=Obj(fallback="balsa", failureMode=obs("crumbles", "judged",
    "JUDGED"), soundFamily=obs("crunch", "judged", "JUDGED")), tobacco=Obj(state="loose", failureMode=obs("crumbles",
    "judged", "JUDGED"), soundFamily=obs("rustle", "judged", "JUDGED")), thigh=Obj(modulus=mod(14000, 8500, 45000,
    "indentation", "calc", "PMC5007013"), poisson=q(0.49, 0.49, 0.49, "est", "PMC5007013"), layerThickness=q(0.045,
    0.045, 0.045, "est", "PMC5007013"), maxStrain=q(0.45, 0.45, 0.45, "est", "PMC5007013"), recovery=q(2, 2, 2, "est",
    "PMC5007013"), markStays=0), buttock=Obj(modulus=mod(10000, 8000, 35000, "sitting person", "calc", "ISOGAI2022"),
    poisson=q(0.49, 0.49, 0.49, "est", "ISOGAI2022"), layerThickness=q(0.05, 0.05, 0.05, "est", "ISOGAI2022"),
    maxStrain=q(0.7, 0.7, 0.7, "est", "ISOGAI2022"), recovery=q(5, 5, 5, "est", "ISOGAI2022"), markStays=0),
    calf=Obj(modulus=mod(19400, 11000, 50000, "indentation", "calc", "PMID8823672"), poisson=q(0.49, 0.49, 0.49, "est",
    "PMID8823672"), layerThickness=q(0.04, 0.04, 0.04, "est", "PMID8823672"), maxStrain=q(0.45, 0.45, 0.45, "est",
    "PMID8823672"), recovery=q(2, 2, 2, "est", "PMID8823672"), markStays=0), knee=Obj(modulus=mod(50000, 35000, 180000,
    "indentation", "est", "PMID26989030"), poisson=q(0.48, 0.48, 0.48, "est", "PMID26989030"), layerThickness=q(0.009,
    0.009, 0.009, "est", "PMID26989030"), maxStrain=q(0.4, 0.4, 0.4, "est", "PMID26989030"), recovery=q(1, 1, 1, "est",
    "PMID26989030"), markStays=0), shin=Obj(modulus=mod(60000, 40000, 200000, "indentation", "est", "PMC9907614"),
    poisson=q(0.48, 0.48, 0.48, "est", "PMC9907614"), layerThickness=q(0.005, 0.005, 0.005, "est", "PMC9907614"),
    maxStrain=q(0.35, 0.35, 0.35, "est", "PMC9907614"), recovery=q(0.5, 0.5, 0.5, "est", "PMC9907614"), markStays=0),
    belly=Obj(modulus=mod(10000, 7500, 18000, "indentation", "calc", "REMUS2024"), poisson=q(0.49, 0.49, 0.49, "est",
    "REMUS2024"), layerThickness=q(0.055, 0.055, 0.055, "est", "REMUS2024"), maxStrain=q(0.65, 0.65, 0.65, "est",
    "REMUS2024"), recovery=q(1.5, 1.5, 1.5, "est", "REMUS2024"), markStays=0), palm=Obj(modulus=mod(81500, 39000,
    171000, "compression", "calc", "SPARTACUS2021"), poisson=q(0.48, 0.48, 0.48, "est", "SPARTACUS2021"),
    layerThickness=q(0.008, 0.008, 0.008, "est", "SPARTACUS2021"), maxStrain=q(0.45, 0.45, 0.45, "est",
    "SPARTACUS2021"), recovery=q(1, 1, 1, "est", "SPARTACUS2021"), markStays=0))

# Handbook specific gravities are oven-dry mass over volume at 12% moisture, hence the 1.12.
def fpl(sg):
    return q(iround(sg * 1120), iround(sg * 1010), iround(sg * 1230), "calc", "FPL2010")

def dried(rho, lo=undefined, hi=undefined):
    if lo is undefined:
        lo = rho * 0.9
    if hi is undefined:
        hi = rho * 1.1
    return q(rho, iround(lo), iround(hi), "rec", "WOODDB")

def listed(lo, hi, src="ETBSOLID", value=undefined):
    if value is undefined:
        value = (lo + hi) / 2
    return q(value, lo, hi, "rec", src)

def nist(rho):
    return q(rho, rho * 0.99, rho * 1.01, "rec", "NISTX")

def clear(ior=undefined, lo=undefined, hi=undefined, src=undefined):
    return Obj(ior=q(ior, lo, hi, "rec", src), transmission=q(paneTransmission(ior), paneTransmission(hi),
        paneTransmission(lo), "calc", src))

E_WOOD = q(0.6, 0.4, 0.65, "rec", "FACTBOOK2006")
E_STEEL = q(0.6, 0.4, 0.8, "rec", "FACTBOOK2006")
E_GLASS = q(0.66, 0.5, 0.9, "rec", "FACTBOOK2006")
E_PLASTIC = q(0.69, 0.4, 0.8, "rec", "FACTBOOK2006")
E_RUBBER = q(0.83, 0.6, 0.85, "rec", "FACTBOOK2006")
E_SOFT_METAL = ASSUME(0.4, 0.2, 0.6)
E_STONE = ASSUME(0.5, 0.3, 0.7)
E_CERAMIC = ASSUME(0.5, 0.3, 0.7)
E_DEAD = ASSUME(0.1, 0, 0.25)

MATERIALS = deepFreeze(Obj(
# Woods at about 12% moisture
oak=mat("wood", q(706, 675, 762, "calc", "FPL2010"), [0.45, 0.65], E_WOOD, None,
    MATERIAL_SOFT_PROPS.oak), walnut=mat("wood", fpl(0.55), [0.35, 0.6], E_WOOD, None,
    MATERIAL_SOFT_PROPS.walnut), beech=mat("wood", dried(710), [0.4, 0.6], E_WOOD, None,
    MATERIAL_SOFT_PROPS.beech), maple=mat("wood", fpl(0.63), [0.35, 0.55], E_WOOD, None,
    MATERIAL_SOFT_PROPS.maple), birch=mat("wood", fpl(0.62), [0.4, 0.6], E_WOOD, None,
    MATERIAL_SOFT_PROPS.birch), cherry=mat("wood", fpl(0.5), [0.35, 0.55], E_WOOD, None,
    MATERIAL_SOFT_PROPS.cherry), ashWood=mat("wood", dried(680), [0.45, 0.7], E_WOOD, None,
    MATERIAL_SOFT_PROPS.ashWood), elm=mat("wood", fpl(0.5), [0.5, 0.7], E_WOOD, None,
    MATERIAL_SOFT_PROPS.elm), mahogany=mat("wood", dried(590), [0.3, 0.55], E_WOOD, None,
    MATERIAL_SOFT_PROPS.mahogany), teak=mat("wood", dried(655), [0.45, 0.7], E_WOOD, None,
    MATERIAL_SOFT_PROPS.teak), yew=mat("wood", dried(675), [0.4, 0.6], E_WOOD, None,
    MATERIAL_SOFT_PROPS.yew), ebony=mat("wood", dried(955), [0.2, 0.4], E_WOOD, None,
    MATERIAL_SOFT_PROPS.ebony), briar=mat("wood", dried(910), [0.2, 0.45], E_WOOD, None,
    MATERIAL_SOFT_PROPS.briar), poplar=mat("wood", fpl(0.42), [0.5, 0.75], E_WOOD, None,
    MATERIAL_SOFT_PROPS.poplar), pine=mat("wood", fpl(0.35), [0.55, 0.75], E_WOOD, None,
    MATERIAL_SOFT_PROPS.pine), spruce=mat("wood", fpl(0.4), [0.5, 0.75], E_WOOD, None,
    MATERIAL_SOFT_PROPS.spruce), cedar=mat("wood", fpl(0.32), [0.55, 0.8], E_WOOD, None,
    MATERIAL_SOFT_PROPS.cedar), cypress=mat("wood", fpl(0.46), [0.5, 0.75], E_WOOD, None,
    MATERIAL_SOFT_PROPS.cypress), bamboo=mat("wood", q(675, 500, 850, "rec", "WOODDB"), [0.35, 0.55], E_WOOD, None,
    MATERIAL_SOFT_PROPS.bamboo), rattan=mat("wood", ASSUME(500, 350, 700), [0.55, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.rattan), cork=mat("wood", listed(200, 250), [0.85, 0.95], ASSUME(0.6, 0.5, 0.7), None,
    MATERIAL_SOFT_PROPS.cork), 
# Metals
castIron=mat("metal", listed(6800, 7800, "ETBMETAL", 7200), [0.5, 0.8], E_STEEL, None,
    MATERIAL_SOFT_PROPS.castIron), wroughtIron=mat("metal", q(7750, 7600, 7870, "rec", "ETBMETAL"), [0.45, 0.8],
    E_STEEL, None, MATERIAL_SOFT_PROPS.wroughtIron), steel=mat("metal", q(7850, 7750, 7900, "rec", "ETBMETAL"), [0.2,
    0.5], E_STEEL, None, MATERIAL_SOFT_PROPS.steel), stainlessSteel=mat("metal", listed(7480, 8000, "ETBMETAL", 7900),
    [0.15, 0.45], E_STEEL, None, MATERIAL_SOFT_PROPS.stainlessSteel), brass=mat("metal", listed(8400, 8730, "ETBMETAL",
    8530), [0.15, 0.4], E_SOFT_METAL, None, MATERIAL_SOFT_PROPS.brass), bronze=mat("metal", listed(7400, 8900,
    "ETBMETAL", 8600), [0.25, 0.55], E_SOFT_METAL, None, MATERIAL_SOFT_PROPS.bronze), copper=mat("metal", nist(8960),
    [0.2, 0.5], E_SOFT_METAL, None, MATERIAL_SOFT_PROPS.copper), aluminium=mat("metal", nist(2699), [0.2, 0.45],
    E_SOFT_METAL, None, MATERIAL_SOFT_PROPS.aluminium), silver=mat("metal", nist(10500), [0.05, 0.25], E_SOFT_METAL,
    None, MATERIAL_SOFT_PROPS.silver), gold=mat("metal", nist(19320), [0.05, 0.25], E_SOFT_METAL, None,
    MATERIAL_SOFT_PROPS.gold), lead=mat("metal", nist(11350), [0.5, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.lead), zinc=mat("metal", nist(7133), [0.35, 0.6], E_SOFT_METAL, None,
    MATERIAL_SOFT_PROPS.zinc), 
# Stone and masonry
marble=mat("stone", listed(2600, 2800), [0.1, 0.45], E_STONE, None, MATERIAL_SOFT_PROPS.marble), granite=mat("stone",
    listed(2600, 2800), [0.1, 0.5], E_STONE, None, MATERIAL_SOFT_PROPS.granite), limestone=mat("stone", listed(2700,
    2800), [0.6, 0.9], E_STONE, None, MATERIAL_SOFT_PROPS.limestone), sandstone=mat("stone", listed(2100, 2400), [0.75,
    0.95], E_STONE, None, MATERIAL_SOFT_PROPS.sandstone), slateStone=mat("stone", listed(2600, 3300, "ETBSOLID", 2800),
    [0.5, 0.8], E_STONE, None, MATERIAL_SOFT_PROPS.slateStone), alabaster=mat("stone", listed(2700, 2800), [0.2, 0.5],
    E_STONE, None, MATERIAL_SOFT_PROPS.alabaster), brick=mat("stone", listed(1400, 2400, "ETBSOLID", 1900), [0.8, 0.95],
    E_STONE, None, MATERIAL_SOFT_PROPS.brick), concrete=mat("stone", listed(2000, 2400, "ETBSOLID", 2300), [0.7, 0.95],
    E_STONE, None, MATERIAL_SOFT_PROPS.concrete), plaster=mat("stone", ASSUME(1200, 800, 1700), [0.85, 0.95], E_DEAD,
    None, MATERIAL_SOFT_PROPS.plaster), 
# Ceramic
porcelain=mat("ceramic", listed(2300, 2500), [0.05, 0.3], E_CERAMIC, None,
    MATERIAL_SOFT_PROPS.porcelain), stoneware=mat("ceramic", ASSUME(2200, 2000, 2400), [0.3, 0.8], E_CERAMIC, None,
    MATERIAL_SOFT_PROPS.stoneware), earthenware=mat("ceramic", q(1900, 1700, 2200, "est", "ETBSOLID"), [0.7, 0.95],
    E_CERAMIC, None, MATERIAL_SOFT_PROPS.earthenware), fritware=mat("ceramic", ASSUME(2100, 1900, 2300), [0.1, 0.4],
    E_CERAMIC, None, MATERIAL_SOFT_PROPS.fritware), clay=mat("ceramic", listed(1800, 2600, "ETBSOLID", 1900), [0.8,
    0.95], E_DEAD, None, MATERIAL_SOFT_PROPS.clay), meerschaum=mat("ceramic", listed(1000, 1300), [0.3, 0.6], E_CERAMIC,
    None, MATERIAL_SOFT_PROPS.meerschaum), 
# Glass
sodaGlass=mat("glass", q(2500, 2400, 2800, "rec", "ETBSOLID"), [0, 0.05], E_GLASS, clear(1.52, 1.51, 1.53, "RUBIN1985"),
    MATERIAL_SOFT_PROPS.sodaGlass), leadGlass=mat("glass", q(3100, 2900, 5900, "rec", "ETBSOLID"), [0, 0.03], E_GLASS,
    clear(1.62, 1.57, 1.75, "ETBREFR"), MATERIAL_SOFT_PROPS.leadGlass), borosilicateGlass=mat("glass", nist(2230), [0,
    0.05], E_GLASS, merge(clear(1.47, 1.46, 1.48, "ASSUMED"), ior=ASSUME(1.47, 1.46, 1.48)),
    MATERIAL_SOFT_PROPS.borosilicateGlass), 
# Leather and textile
leather=mat("leather", q(860, 800, 1000, "rec", "ETBSOLID"), [0.4, 0.75], E_DEAD, None,
    MATERIAL_SOFT_PROPS.leather), parchment=mat("leather", ASSUME(1100, 900, 1300), [0.6, 0.85], E_DEAD, None,
    MATERIAL_SOFT_PROPS.parchment), wool=mat("textile", q(320, 80, 450, "rec", "SZATKOWSKI2025"), [0.85, 1], E_DEAD,
    None, MATERIAL_SOFT_PROPS.wool), felt=mat("textile", ASSUME(250, 150, 400), [0.9, 1], E_DEAD, None,
    MATERIAL_SOFT_PROPS.felt), linen=mat("textile", ASSUME(450, 250, 700), [0.8, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.linen), cotton=mat("textile", ASSUME(400, 200, 700), [0.8, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.cotton), silk=mat("textile", ASSUME(400, 200, 700), [0.35, 0.7], E_DEAD, None,
    MATERIAL_SOFT_PROPS.silk), velvet=mat("textile", ASSUME(250, 150, 400), [0.85, 1], E_DEAD, None,
    MATERIAL_SOFT_PROPS.velvet), 
# Paper
paper=mat("paper", listed(700, 1150, "ETBSOLID", 800), [0.75, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.paper), cardboard=mat("paper", q(700, 600, 850, "rec", "ETBSOLID"), [0.8, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.cardboard), papyrus=mat("paper", ASSUME(600, 400, 800), [0.8, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.papyrus), 
# Plastics
acrylic=mat("plastic", nist(1190), [0, 0.2], E_PLASTIC, clear(1.49, 1.48, 1.5, "ETBREFR"),
    MATERIAL_SOFT_PROPS.acrylic), polycarbonate=mat("plastic", q(1200, 1180, 1220, "rec", "PBVALUES"), [0, 0.3],
    E_PLASTIC, clear(1.585, 1.58, 1.59, "PBVALUES"), MATERIAL_SOFT_PROPS.polycarbonate), pet=mat("plastic", nist(1380),
    [0.1, 0.5], E_PLASTIC, clear(1.575, 1.57, 1.58, "PBVALUES"), MATERIAL_SOFT_PROPS.pet), polypropylene=mat("plastic",
    q(900, 890, 920, "rec", "PBVALUES"), [0.3, 0.6], E_PLASTIC, None,
    MATERIAL_SOFT_PROPS.polypropylene), polyethylene=mat("plastic", nist(930), [0.35, 0.65], E_PLASTIC, None,
    MATERIAL_SOFT_PROPS.polyethylene), polystyrene=mat("plastic", nist(1060), [0.2, 0.5], E_PLASTIC, None,
    MATERIAL_SOFT_PROPS.polystyrene), abs=mat("plastic", q(1060, 1030, 1080, "rec", "ETBSOLID"), [0.25, 0.55],
    E_PLASTIC, None, MATERIAL_SOFT_PROPS.abs), pvc=mat("plastic", listed(1390, 1420), [0.3, 0.6], E_PLASTIC, None,
    MATERIAL_SOFT_PROPS.pvc), nylon=mat("plastic", listed(1120, 1170), [0.3, 0.6], E_PLASTIC, None,
    MATERIAL_SOFT_PROPS.nylon), bakelite=mat("plastic", q(1360, 1300, 1450, "rec", "ETBSOLID"), [0.15, 0.4], E_PLASTIC,
    None, MATERIAL_SOFT_PROPS.bakelite), ebonite=mat("plastic", q(1150, 1100, 1250, "rec", "ETBSOLID"), [0.1, 0.35],
    E_PLASTIC, None, MATERIAL_SOFT_PROPS.ebonite), celluloid=mat("plastic", q(1400, 1350, 1450, "rec", "ETBSOLID"),
    [0.1, 0.35], E_PLASTIC, None, MATERIAL_SOFT_PROPS.celluloid), polyurethaneFoam=mat("foam", q(30, 20, 60, "rec",
    "ETBSOLID"), [0.9, 1], E_DEAD, None, MATERIAL_SOFT_PROPS.polyurethaneFoam), down=mat("fill", q(20, 5, 45, "est",
    "WILDE2004"), [0.95, 1], E_DEAD, None, MATERIAL_SOFT_PROPS.down), upholstery=mat("upholstery", q(45, 25, 80, "rec",
    "GOSSELIN2015"), [0.85, 1], E_DEAD, None, MATERIAL_SOFT_PROPS.upholstery), 
# Rubber
rubber=mat("rubber", q(1100, 920, 1200, "rec", "ETBSOLID"), [0.75, 0.95], E_RUBBER, None,
    MATERIAL_SOFT_PROPS.rubber), rubberFoam=mat("foam", listed(60, 250, "ETBSOLID", 120), [0.9, 1], E_DEAD, None,
    MATERIAL_SOFT_PROPS.rubberFoam), 
# Wax and animal materials
paraffin=mat("wax", q(900, 880, 930, "rec", "ETBSOLID"), [0.35, 0.6], E_DEAD, None,
    MATERIAL_SOFT_PROPS.paraffin), beeswax=mat("wax", q(960, 950, 970, "rec", "ETBSOLID"), [0.35, 0.6], E_DEAD, None,
    MATERIAL_SOFT_PROPS.beeswax), tallow=mat("wax", listed(900, 970, "ETBSOLID", 950), [0.4, 0.65], E_DEAD, None,
    MATERIAL_SOFT_PROPS.tallow), ivory=mat("bone", listed(1800, 1900), [0.25, 0.45], ASSUME(0.6, 0.4, 0.8), None,
    MATERIAL_SOFT_PROPS.ivory), bone=mat("bone", listed(1700, 2000), [0.5, 0.9], ASSUME(0.5, 0.3, 0.7), None,
    MATERIAL_SOFT_PROPS.bone), amberResin=mat("bone", listed(1060, 1100), [0.05, 0.25], ASSUME(0.5, 0.3, 0.7), None,
    MATERIAL_SOFT_PROPS.amberResin), charcoal=mat("fuel", listed(300, 600, "ETBSOLID", 400), [0.85, 0.98], E_DEAD, None,
    MATERIAL_SOFT_PROPS.charcoal), tobacco=mat("fuel", q(280, 200, 360, "est", "NCI"), [0.75, 0.95], E_DEAD, None,
    MATERIAL_SOFT_PROPS.tobacco), 
# Soft tissues at rest (effective mechanical values for drawing; no medical claims)
thigh=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None, MATERIAL_SOFT_PROPS.thigh), buttock=mat("tissue", TISSUE_RHO,
    [0.55, 0.8], E_DEAD, None, MATERIAL_SOFT_PROPS.buttock), calf=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.calf), knee=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.knee), shin=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.shin), belly=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None,
    MATERIAL_SOFT_PROPS.belly), palm=mat("tissue", TISSUE_RHO, [0.55, 0.8], E_DEAD, None, MATERIAL_SOFT_PROPS.palm)))

# Registry key of each physically meaningful atelier material name. Colour-ladder and emitter
# names (`coal`, `ash`, `ink`, `slate`, `amber`, `ember`, ...) carry no substance and are absent
# here and from `MATERIALS`, so a part painted with one needs an explicit body rule.
MATERIAL_ALIASES = freeze_data(Obj(herringboneOak="oak", verdigris="copper", travertine="limestone",
    terracotta="earthenware", zellige="earthenware", flutedGlass="sodaGlass", floorboard="oak", wainscot="walnut",
    bark="oak", ashlar="limestone", tile="earthenware", terrazzo="concrete", slateBoard="slateStone",
    wetSlate="slateStone", plinthSlab="limestone", stainless="stainlessSteel", chrome="steel", bronzeDark="bronze",
    gold="brass", woolTwill="wool", ruledPaper="paper", ruledPaperTurn="paper", pages="paper", bookOxblood="cardboard",
    bookSlate="cardboard", bookOlive="cardboard", wax="beeswax", lampGlass="sodaGlass", nightGlass="sodaGlass",
    nightGlassFrost="sodaGlass", fresnelGlass="sodaGlass", clearGlass="sodaGlass", mirror="sodaGlass",
    opticalGlass="sodaGlass", crystalGlass="leadGlass", plastic="polypropylene", plasticGloss="abs"))

def materialKeyOf(name):
    """Registry key for an atelier material name or registry key; `null` when it has no physics."""
    if has_own(MATERIALS, name):
        return name
    return MATERIAL_ALIASES[name] if has_own(MATERIAL_ALIASES, name) else None

def getMaterial(name):
    key = materialKeyOf(name)
    if not key:
        raise RangeError(f"getMaterial: unknown material \"{text(name)}\"")
    return MATERIALS[key]

def listedMu(muS, muK=None):
    return Obj(muS=muS, muK=muK)

def fr(value, lo=undefined, hi=undefined):
    if lo is undefined:
        lo = value * 0.8
    if hi is undefined:
        hi = value * 1.2
    return q(value, lo, hi, "rec", "ETBFRIC")

# Dry sliding pairs keyed by `a|b` in alphabetical order. Keys are materials or families.
# Values depend on finish and speed; the spread is part of the datum.
FRICTION = deepFreeze(Obj({"oak|oak": listedMu(fr(0.62, 0.54, 0.62), fr(0.48, 0.32, 0.48)),
    "wood|wood": listedMu(fr(0.38, 0.25, 0.5), q(0.35, 0.3, 0.5, "rec", "FPL2010")), "metal|wood": listedMu(fr(0.4, 0.2,
    0.6), q(0.35, 0.3, 0.5, "rec", "FPL2010")), "stone|wood": listedMu(fr(0.3, 0.2, 0.4)),
    "concrete|wood": listedMu(fr(0.62)), "brick|wood": listedMu(fr(0.6)), "castIron|oak": listedMu(fr(0.49)),
    "leather|wood": listedMu(fr(0.35, 0.3, 0.4)), "leather|metal": listedMu(fr(0.5, 0.4, 0.6), fr(0.5, 0.3, 0.56)),
    "ceramic|wood": listedMu(ASSUME(0.35, 0.25, 0.5), ASSUME(0.3, 0.2, 0.4)), "glass|wood": listedMu(ASSUME(0.35, 0.2,
    0.5), ASSUME(0.3, 0.2, 0.4)), "paper|wood": listedMu(ASSUME(0.4, 0.25, 0.6), ASSUME(0.35, 0.2, 0.5)),
    "textile|wood": listedMu(ASSUME(0.4, 0.25, 0.6), ASSUME(0.35, 0.2, 0.5)), "plastic|wood": listedMu(ASSUME(0.35, 0.2,
    0.5), ASSUME(0.3, 0.2, 0.4)), "rubber|wood": listedMu(ASSUME(0.75, 0.5, 0.95), ASSUME(0.65, 0.4, 0.85)),
    "concrete|rubber": listedMu(fr(0.72, 0.6, 0.85)), "cardboard|rubber": listedMu(fr(0.65, 0.5, 0.8)),
    "rubber|rubber": listedMu(fr(1.16)), "glass|glass": listedMu(fr(0.95, 0.9, 1), fr(0.4)),
    "glass|metal": listedMu(fr(0.6, 0.5, 0.7)), "steel|steel": listedMu(fr(0.65, 0.5, 0.8), fr(0.42)),
    "brass|steel": listedMu(fr(0.51), fr(0.44)), "aluminium|steel": listedMu(fr(0.61), fr(0.47)),
    "bronze|castIron": listedMu(fr(0.22)), "acrylic|acrylic": listedMu(fr(0.8)), "acrylic|steel": listedMu(fr(0.45, 0.4,
    0.5)), "polystyrene|polystyrene": listedMu(fr(0.5)), "polystyrene|steel": listedMu(fr(0.33, 0.3, 0.35)),
    "nylon|nylon": listedMu(fr(0.2, 0.15, 0.25)), "nylon|steel": listedMu(fr(0.4)), "castIron|paper": listedMu(fr(0.2)),
    "default": listedMu(ASSUME(0.4, 0.2, 0.7), ASSUME(0.3, 0.15, 0.6))}))

def pairKey(a, b):
    return f"{text(a)}|{text(b)}" if a < b else f"{text(b)}|{text(a)}"

def frictionBetween(a, b):
    """Most specific friction record for two materials: exact pair, then family pair, then default."""
    ka = materialKeyOf(a)
    kb = materialKeyOf(b)
    if not ka or not kb:
        raise RangeError(f"frictionBetween: unknown material \"{text(b if ka else a)}\"")
    fa = MATERIALS[ka].family
    fb = MATERIALS[kb].family
    return js_at(FRICTION, pairKey(ka, kb)) or js_at(FRICTION, pairKey(ka, fb)) or js_at(FRICTION, pairKey(fa,
        kb)) or js_at(FRICTION, pairKey(fa, fb)) or FRICTION.default

# ── 3. Family Plausibility Bands ─────────────────────────────────────────────
def band(w, d=undefined, h=undefined, mass=undefined, bulk=undefined, src=undefined, extra=undefined, *_):
    if extra is undefined:
        extra = Obj()
    return merge(Obj(w=w, d=d, h=h, mass=mass, bulk=bulk, seatY=None, basis="est", src=src), extra)

# Envelopes around recorded and published objects. `w`, `d`, `h` are bounding-box metres,
# `mass` is kilograms, `bulk` is mass over bounding-box volume (kg/m^3). A `form` narrows its
# family: bulk density separates forms far better than mass alone, so an error in density,
# scale or units almost always leaves its form band even when the mass looks reasonable.
FAMILY_BANDS = deepFreeze(Obj(chair=Obj(label="Chairs and stools", overall=band([0.25, 1.15], [0.22, 1.2], [0.25, 1.5],
    [0.8, 55], [8, 450], ["MET", "VAM", "MAKERS"], Obj(seatY=[0, 0.9])), forms=Obj(frame=band([0.35, 0.85], [0.3, 0.95],
    [0.5, 1.5], [1.2, 18], [10, 70], ["MET", "VAM", "MAKERS"], Obj(seatY=[0.24, 0.53])), stool=band([0.25, 0.7], [0.22,
    0.7], [0.25, 0.72], [0.8, 16], [15, 330], ["MET", "VAM"], Obj(seatY=[0.25, 0.72])), bar_stool=band([0.28, 0.65],
    [0.28, 0.65], [0.6, 1.2], [2, 22], [10, 160], ["VAM", "NKBA"], Obj(seatY=[0.58, 0.88])), upholstered=band([0.55,
    1.15], [0.6, 1.2], [0.55, 1.2], [8, 55], [20, 85], ["VAM", "MAKERS"], Obj(seatY=[0.32, 0.52])), metal=band([0.4,
    0.95], [0.4, 0.95], [0.6, 1.15], [3, 40], [15, 140], ["VAM", "MAKERS"], Obj(seatY=[0.32, 0.53])), floor=band([0.28,
    0.7], [0.35, 0.8], [0.25, 0.7], [0.8, 9], [10, 90], ["MAKERS"], Obj(seatY=[0, 0.14])))),
    sofa=Obj(label="Sofas, benches, daybeds", overall=band([0.9, 3.4], [0.35, 2.1], [0.35, 1.5], [10, 260], [10, 220],
    ["MET", "VAM", "MAKERS"], Obj(seatY=[0.2, 0.55])), forms=Obj(upholstered=band([1.1, 3.4], [0.6, 1.3], [0.5, 1.2],
    [15, 160], [13, 75], ["MAKERS"], Obj(seatY=[0.32, 0.52])), frame=band([0.9, 3.3], [0.35, 1.35], [0.6, 1.5], [12,
    220], [10, 180], ["MET", "VAM"], Obj(seatY=[0.35, 0.55])), platform=band([1.5, 2.4], [0.6, 2.1], [0.2, 1.2], [15,
    220], [15, 180], ["MET", "VAM"], Obj(seatY=[0.2, 0.55])))), table=Obj(label="Tables and desks", overall=band([0.35,
    4.5], [0.3, 2], [0.2, 1.3], [2, 320], [8, 260], ["ADA2010", "NKBA", "MOMA"]), forms=Obj(dining=band([0.6, 4.5],
    [0.55, 1.8], [0.68, 0.8], [8, 200], [8, 160], ["MOMA", "ADA2010"]), desk=band([0.7, 2.7], [0.45, 1.3], [0.68, 0.9],
    [12, 260], [15, 220], ["MOMA", "BIFMA2006"]), bench=band([0.8, 3], [0.45, 1], [0.75, 1.3], [15, 320], [20, 260],
    ["BIFMA2006"]), low=band([0.35, 1.6], [0.3, 1.2], [0.2, 0.55], [2, 80], [15, 260], ["CMA"]))),
    vessel=Obj(label="Vases and vessels", overall=band([0.02, 0.8], [0.02, 0.8], [0.015, 1.3], [0.01, 60], [15, 1900],
    ["MET", "VAM"]), forms=Obj(ceramic=band([0.03, 0.8], [0.03, 0.8], [0.03, 1.3], [0.05, 60], [40, 1200], ["MET",
    "VAM"]), glass=band([0.02, 0.6], [0.02, 0.6], [0.03, 0.9], [0.03, 20], [40, 1100], ["MET", "VAM"]),
    metal=band([0.03, 0.8], [0.03, 0.8], [0.015, 1.2], [0.05, 60], [40, 1900], ["VAM"]), filled=band([0.05, 0.13],
    [0.05, 0.13], [0.15, 0.42], [0.4, 3.2], [500, 1500], ["ASSUMED"]), cup=band([0.05, 0.2], [0.05, 0.2], [0.015, 0.16],
    [0.03, 0.8], [90, 1300], ["VAM"]))), chandelier=Obj(label="Chandeliers and hanging lights", overall=band([0.12, 4],
    [0.05, 4], [0.05, 5], [0.2, 1000], [1.5, 260], ["VAM", "MET", "MAKERS"]), forms=Obj(metal=band([0.3, 3], [0.3, 3],
    [0.2, 3.5], [2, 900], [15, 110], ["VAM"]), glass=band([0.3, 3], [0.3, 3], [0.3, 4], [4, 900], [15, 170], ["VAM",
    "MAKERS"]), paper=band([0.2, 1.5], [0.2, 1.5], [0.2, 2.5], [0.2, 6], [1.5, 20], ["MAKERS"]), ring=band([0.3, 3],
    [0.3, 3], [0.03, 0.4], [1, 60], [20, 260], ["MAKERS"]), pendant=band([0.12, 0.9], [0.12, 0.9], [0.15, 3], [0.4, 25],
    [3, 200], ["VAM", "MOMA"]))), screen=Obj(label="Screens and displays", overall=band([0.05, 30], [0.005, 1], [0.08,
    21], [0.08, 3000], [0.5, 2600], ["SMG", "VAM", "MAKERS"]), forms=Obj(projection=band([1, 30], [0.005, 1], [0.6, 21],
    [3, 3000], [0.5, 400], ["SMPTE431"]), crt_console=band([0.4, 1.3], [0.25, 0.85], [0.6, 1.25], [20, 110], [90, 270],
    ["SMG"]), crt_table=band([0.15, 0.95], [0.18, 0.75], [0.15, 0.8], [2.5, 95], [140, 330], ["SMG", "MAKERS"]),
    flat=band([0.3, 2.6], [0.008, 0.16], [0.2, 1.5], [2, 90], [200, 700], ["MAKERS"]), laptop=band([0.22, 0.45], [0.18,
    0.4], [0.01, 0.08], [0.8, 5], [500, 2000], ["MAKERS"]), handheld=band([0.05, 0.3], [0.005, 0.03], [0.09, 0.36],
    [0.08, 1.2], [900, 2600], ["MAKERS"]))), book=Obj(label="Books and written media", overall=band([0.02, 25], [0.0001,
    0.9], [0.0001, 0.6], [0.003, 45], [60, 2300], ["MET", "VAM"]), forms=Obj(tablet=band([0.02, 0.35], [0.01, 0.4],
    [0.01, 0.4], [0.02, 9], [500, 2300], ["MET", "SMG"]), codex=band([0.05, 0.6], [0.004, 0.65], [0.004, 0.65], [0.03,
    45], [350, 1300], ["MET", "VAM"]), open=band([0.1, 1.2], [0.1, 0.9], [0.002, 0.3], [0.03, 25], [200, 1300], ["MET",
    "VAM"]), row=band([0.03, 3], [0.08, 0.6], [0.1, 0.65], [0.2, 120], [250, 1200], ["ASSUMED"]), scroll=band([0.05,
    25], [0.01, 0.6], [0.0005, 0.6], [0.02, 6], [60, 1300], ["MET"]), loose=band([0.05, 0.9], [0.0001, 0.8], [0.0001,
    0.6], [0.003, 3], [60, 1200], ["CARSON1952"]))), door=Obj(label="Doors", overall=band([0.45, 5], [0.015, 3.2], [1.4,
    5], [6, 4000], [15, 8900], ["MET", "VAM", "ADA2010"]), forms=Obj(leaf=band([0.45, 1.7], [0.015, 0.25], [1.4, 3.6],
    [6, 260], [100, 1100], ["MET", "VAM"]), framed=band([0.55, 3], [0.03, 0.6], [1.5, 4.2], [15, 500], [60, 900],
    ["MET", "VAM"]), glass=band([0.6, 1.4], [0.008, 0.12], [1.9, 3], [25, 160], [200, 2600], ["MAKERS"]),
    paper=band([0.45, 1.1], [0.015, 0.06], [1.4, 2.6], [2, 14], [40, 400], ["ASSUMED"]), bronze=band([0.6, 5], [0.02,
    0.4], [1.8, 5], [150, 4000], [500, 8900], ["VAM"]), revolving=band([1.6, 3.2], [1.6, 3.2], [2.1, 3.4], [250, 2500],
    [15, 160], ["MAKERS"]))), window=Obj(label="Windows", overall=band([0.2, 14], [0.004, 3], [0.25, 20], [1, 30000],
    [8, 2900], ["MET", "VAM"]), forms=Obj(casement=band([0.25, 1.6], [0.02, 0.35], [0.3, 2.6], [2, 120], [40, 900],
    ["MET", "VAM"]), sash=band([0.45, 1.8], [0.05, 0.35], [0.7, 3.2], [12, 220], [50, 800], ["ASSUMED"]),
    leaded=band([0.2, 3], [0.005, 0.12], [0.3, 6], [1, 400], [100, 2700], ["VAM", "MET"]), lattice=band([0.2, 3], [0.01,
    0.6], [0.2, 3], [1, 200], [30, 700], ["MET"]), stone=band([0.3, 14], [0.04, 0.8], [0.4, 20], [20, 30000], [200,
    2800], ["MET"]), glazed=band([0.4, 6], [0.004, 0.3], [0.4, 6], [5, 1500], [60, 2600], ["ASSUMED"]))),
    smoking=Obj(label="Smoking articles and accessories", overall=band([0.006, 0.75], [0.005, 0.3], [0.005, 0.3],
    [0.0005, 3], [15, 9000], ["SMG", "VAM"]), forms=Obj(cigar=band([0.07, 0.24], [0.008, 0.026], [0.008, 0.026], [0.001,
    0.025], [130, 420], ["NCI", "RICE1976"]), cigarette=band([0.065, 0.125], [0.005, 0.01], [0.005, 0.01], [0.0005,
    0.0015], [120, 420], ["ASSUMED"]), pipe=band([0.08, 0.6], [0.015, 0.09], [0.02, 0.2], [0.01, 0.5], [25, 700],
    ["SMG", "VAM"]), ashtray=band([0.06, 0.3], [0.06, 0.3], [0.012, 0.16], [0.05, 3], [60, 5500], ["SMG", "MOMA"]),
    lighter=band([0.02, 0.12], [0.008, 0.08], [0.03, 0.12], [0.01, 0.4], [300, 4500], ["SMG"]), small=band([0.02, 0.3],
    [0.005, 0.12], [0.005, 0.12], [0.001, 0.5], [30, 9000], ["VAM", "SMG"]))),
    stick=Obj(label="Staffs, walking sticks, canes", overall=band([0.012, 0.5], [0.012, 0.3], [0.7, 3.8], [0.1, 6], [2,
    1100], ["SMG", "VAM", "MET"]), forms=Obj(cane=band([0.015, 0.22], [0.012, 0.12], [0.7, 1.25], [0.1, 1], [4, 900],
    ["SMG", "VAM", "BRADLEY2011"]), staff=band([0.02, 0.35], [0.02, 0.15], [1.3, 3.8], [0.35, 3.2], [4, 1000], ["MET"]),
    crosier=band([0.05, 0.3], [0.02, 0.15], [1.1, 2.2], [0.8, 6], [15, 700], ["VAM", "MET"]))),
    sign=Obj(label="Shop, street and trade signs", overall=band([0.03, 8], [0.001, 2], [0.08, 6], [0.01, 900], [3,
    9000], ["ASSUMED"]), forms=Obj(board=band([0.15, 8], [0.01, 0.4], [0.15, 3], [0.8, 120], [15, 1600], ["ASSUMED"]),
    blade=band([0.03, 0.4], [0.2, 1.6], [0.3, 2], [1, 60], [15, 900], ["ASSUMED"]), box=band([0.08, 6], [0.05, 1.2],
    [0.3, 2], [1, 160], [15, 900], ["ASSUMED"]), plate=band([0.12, 3], [0.005, 0.06], [0.08, 1.2], [0.15, 60], [120,
    9000], ["ASSUMED"]), painted=band([0.1, 12], [0.0005, 0.05], [0.05, 8], [0.01, 5], [3, 9000], ["ASSUMED"]),
    standing=band([0.3, 1.4], [0.15, 1], [0.15, 1.8], [0.6, 40], [12, 700], ["ASSUMED"]), shutter=band([0.7, 5], [0.05,
    0.6], [1.4, 4], [12, 300], [25, 900], ["ASSUMED"]), stone=band([0.3, 4], [0.03, 0.6], [0.15, 1.2], [8, 900], [900,
    2900], ["ASSUMED"]))), streetlamp=Obj(label="Street lamps", overall=band([0.1, 40], [0.1, 40], [0.2, 14], [0.8,
    1500], [0.05, 2600], ["ASSUMED"]), forms=Obj(post=band([0.2, 5], [0.2, 5], [1.8, 14], [20, 1500], [3, 900],
    ["ASSUMED"]), bracket=band([0.1, 1.2], [0.2, 3.5], [0.3, 2.2], [1.5, 90], [3, 600], ["ASSUMED"]), strung=band([0.2,
    40], [0.2, 40], [0.2, 6], [0.8, 80], [0.05, 400], ["ASSUMED"]), stone=band([0.3, 1.2], [0.3, 1.2], [0.8, 3.2], [60,
    1500], [300, 2600], ["ASSUMED"]))), 
# Support families for the engine's general furniture, lights, devices and instruments
storage=Obj(label="Cases, cabinets and shelving", overall=band([0.4, 4], [0.12, 0.8], [0.4, 2.8], [6, 450], [20, 320],
    ["VAM", "ASSUMED"]), forms=Obj()), stand=Obj(label="Lecterns, pedestals and stands", overall=band([0.25, 1.1],
    [0.25, 1.1], [0.4, 2.3], [3, 900], [4, 2900], ["ASSUMED"]), forms=Obj(frame=band([0.25, 1.1], [0.25, 1.1], [0.8,
    2.3], [3, 70], [4, 320], ["ASSUMED"]), stone=band([0.25, 1.1], [0.25, 1.1], [0.4, 1.8], [40, 900], [400, 2900],
    ["ASSUMED"]))), lamp=Obj(label="Portable and standing lights", overall=band([0.05, 0.7], [0.05, 0.7], [0.08, 2.6],
    [0.1, 90], [8, 1500], ["ASSUMED"]), forms=Obj(table=band([0.05, 0.6], [0.05, 0.6], [0.08, 0.9], [0.1, 9], [15,
    1500], ["ASSUMED"]), floor=band([0.18, 0.7], [0.18, 0.7], [1, 2.6], [3, 90], [8, 420], ["ASSUMED"]),
    hand=band([0.06, 0.35], [0.06, 0.35], [0.15, 0.6], [0.3, 5], [40, 700], ["ASSUMED"]), wall=band([0.08, 0.5], [0.1,
    0.6], [0.15, 1], [0.5, 15], [15, 500],
    ["ASSUMED"]))), device=Obj(label="Writing, trading and communication devices", overall=band([0.02, 1.2], [0.005,
    0.9], [0.005, 1.8], [0.008, 220], [80, 5500], ["SMG", "ASSUMED"]), forms=Obj(pen=band([0.09, 0.2], [0.006, 0.02],
    [0.006, 0.02], [0.008, 0.06], [400, 3500], ["ASSUMED"]), desktop=band([0.12, 0.6], [0.12, 0.5], [0.06, 0.6], [0.6,
    40], [100, 1200], ["SMG"]), cabinet=band([0.4, 1.2], [0.35, 0.9], [0.8, 1.8], [40, 220], [90, 420], ["ASSUMED"]),
    pocket=band([0.03, 0.12], [0.03, 0.25], [0.005, 0.04], [0.03, 0.3], [250, 5500],
    ["ASSUMED"]))), decor=Obj(label="Framed works and hangings", overall=band([0.1, 12], [0.002, 12], [0.004, 5], [0.1,
    1500], [15, 900], ["ASSUMED"]), forms=Obj()), instrument=Obj(label="Mechanical and precision instruments",
    overall=band([0.05, 2.2], [0.04, 1.2], [0.03, 2.4], [0.1, 260], [8, 3000], ["ASSUMED"]), forms=Obj()), 
# Building elements. Mass follows size here, so bulk density is what tells the forms apart.
column=Obj(label="Columns, piers and posts", overall=band([0.08, 6], [0.08, 6], [1.4, 24], [40, 700000], [35, 4000],
    ["VITRUVIUS", "ASSUMED"]), forms=Obj(stone=band([0.2, 6], [0.2, 6], [1.4, 24], [80, 700000], [400, 1750],
    ["VITRUVIUS"]), pier=band([0.35, 3.5], [0.35, 3.5], [1.4, 16], [250, 300000], [1100, 1700], ["ASSUMED"]),
    timber=band([0.5, 4], [0.5, 4], [1.8, 10], [40, 9000], [35, 120], ["ASSUMED"]), iron=band([0.08, 1.2], [0.08, 1.2],
    [1.8, 12], [60, 15000], [1100, 4000], ["ASSUMED"]), concrete=band([0.18, 6], [0.18, 6], [1.8, 14], [150, 150000],
    [150, 2200], ["ASSUMED"]))), span=Obj(label="Lintels, arches, arcades, slabs and porches", overall=band([0.8, 20],
    [0.08, 12], [0.12, 14], [8, 250000], [120, 3000], ["VITRUVIUS", "ASSUMED"]), forms=Obj(lintel=band([0.8, 14], [0.1,
    2.4], [0.14, 2.6], [40, 90000], [650, 2900], ["VITRUVIUS"]), timber=band([0.8, 12], [0.08, 9], [0.12, 1.2], [8,
    14000], [120, 800], ["ASSUMED"]), iron=band([0.8, 14], [0.08, 0.6], [0.12, 1], [30, 14000], [1600, 3000],
    ["ASSUMED"]), arch=band([0.9, 8], [0.18, 1.6], [0.9, 12], [120, 80000], [350, 950], ["ASSUMED"]), arcade=band([2,
    20], [0.25, 1.8], [2, 10], [900, 250000], [200, 1450], ["ASSUMED"]), slab=band([1.5, 14], [1.5, 12], [0.12, 0.9],
    [900, 250000], [1300, 2450], ["ASSUMED"]), porch=band([1, 18], [1, 5], [2.4, 14], [1500, 200000], [150, 700],
    ["VITRUVIUS"]))), vault=Obj(label="Vaults and domes", overall=band([1, 14], [0.5, 14], [0.4, 14], [250, 500000],
    [75, 800], ["ASSUMED"]), forms=Obj(shell=band([1, 10], [0.5, 10], [0.4, 8], [250, 120000], [75, 800], ["ASSUMED"]),
    dome=band([1.6, 14], [1.6, 14], [1, 14], [1500, 500000], [90, 700],
    ["ASSUMED"]))), wall=Obj(label="Walls, framed bays and screens", overall=band([0.6, 12], [0.03, 1.4], [1.2, 9], [25,
    120000], [80, 3000], ["ASSUMED"]), forms=Obj(masonry=band([0.8, 12], [0.12, 1.4], [1.6, 9], [250, 120000], [650,
    3000], ["ASSUMED"]), frame=band([0.8, 12], [0.1, 0.45], [1.6, 9], [250, 30000], [650, 1800], ["ASSUMED"]),
    screen=band([0.6, 8], [0.03, 0.9], [1.2, 4], [25, 1400], [80, 300],
    ["ASSUMED"]))), floor=Obj(label="Floor finishes and verandas", overall=band([0.8, 14], [0.8, 14], [0.015, 4.5], [30,
    30000], [10, 2300], ["JAANUS", "ASSUMED"]), forms=Obj(paving=band([0.8, 14], [0.8, 14], [0.03, 0.12], [60, 30000],
    [850, 2300], ["ASSUMED"]), boards=band([0.8, 14], [0.8, 14], [0.015, 0.09], [30, 8000], [400, 820], ["JAANUS",
    "ASSUMED"]), deck=band([0.9, 12], [0.8, 3], [0.3, 4.5], [60, 2500], [10, 45],
    ["ASSUMED"]))), stair=Obj(label="Stairs and platforms", overall=band([0.6, 20], [0.5, 14], [0.08, 6], [40, 600000],
    [150, 2500], ["ADK2013", "VITRUVIUS"]), forms=Obj(platform=band([0.8, 20], [0.5, 14], [0.08, 1.8], [40, 600000],
    [500, 2500], ["VITRUVIUS"]), flight=band([0.6, 6], [0.9, 10], [0.4, 6], [250, 120000], [150, 1500],
    ["ADK2013"]))), rail=Obj(label="Balustrades and railings", overall=band([0.5, 12], [0.03, 0.5], [0.5, 1.4], [5,
    6000], [80, 2100], ["ASSUMED"]), forms=Obj(stone=band([0.5, 12], [0.14, 0.5], [0.6, 1.4], [120, 6000], [900, 2100],
    ["ASSUMED"]), light=band([0.5, 12], [0.03, 0.16], [0.5, 1.4], [5, 2200], [80, 1700],
    ["ASSUMED"]))), roof=Obj(label="Roofs and trusses", overall=band([1.8, 40], [0.08, 20], [0.4, 16], [80, 200000],
    [25, 1100], ["ASSUMED"]), forms=Obj(timber=band([1.8, 16], [0.08, 6], [0.8, 14], [80, 20000], [50, 300],
    ["ASSUMED"]), covered=band([1.8, 18], [1.8, 14], [0.6, 8], [600, 120000], [35, 1000], ["ASSUMED"]), iron=band([1.8,
    40], [1.2, 20], [0.4, 16], [600, 200000], [25, 1100], ["ASSUMED"])))))

def familyBand(family, form=undefined):
    """Band of a family, or of one of its forms. Throws on unknown names."""
    if form is undefined:
        form = None
    entry = FAMILY_BANDS[family] if has_own(FAMILY_BANDS, family) else None
    if not entry:
        raise RangeError(f"familyBand: unknown family \"{text(family)}\"")
    if nil(form):
        return entry.overall
    if not has_own(entry.forms, form):
        raise RangeError(f"familyBand: family \"{text(family)}\" has no form \"{text(form)}\" (expected one of: {join(keys(entry.forms), ", ") or "none"})")
    return entry.forms[form]

def inBand(value, range_, slack=undefined):
    if slack is undefined:
        slack = 0
    return value >= range_[0] * (1 - slack) - 1e-12 and value <= range_[1] * (1 + slack) + 1e-12

# ── 4. Bodies from Parts ─────────────────────────────────────────────────────
def makeBody(mass, com, inertia, volume):
    """A body is `{ mass, com, inertia, volume }`. `com` is `[x, y, z]`; `inertia` holds the
    symmetric tensor about the centre of mass as `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]`, with the
    off-diagonal entries carrying the tensor's own sign (`Ixy = -integral of x y dm`).
    """
    return Obj(mass=mass, com=com, inertia=inertia, volume=volume)

def densityOf(material):
    if is_number(material):
        return assertPositive(material, "density", "densityOf")
    return getMaterial(material).density.value

# Rotates a diagonal inertia by the XYZ Euler angles used across the engine.
def rotatedDiagonal(ix, iy, iz, rotation):
    if not truthy(rotation) or js_at(rotation, 0) == 0 and js_at(rotation, 1) == 0 and js_at(rotation, 2) == 0:
        return [ix, iy, iz, 0, 0, 0]
    a, b, c = take(assertVec3(rotation, "rotation", "part"), 3)
    ca = math.cos(a)
    sa = math.sin(a)
    cb = math.cos(b)
    sb = math.sin(b)
    cc = math.cos(c)
    sc = math.sin(c)
    r = [[cb * cc, -cb * sc, sb], [ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb], [sa * sc - ca * sb * cc,
        sa * cc + ca * sb * sc, ca * cb]]
    def at(i=undefined, j=undefined, *_):
        return r[i][0] * ix * r[j][0] + r[i][1] * iy * r[j][1] + r[i][2] * iz * r[j][2]
    return [at(0, 0), at(1, 1), at(2, 2), at(0, 1), at(0, 2), at(1, 2)]

def boxPart(opts):
    """Solid or part-filled box. `fill` scales the density of hollow carcasses."""
    material, size, at, rotation, fill = fields(opts, material=undefined, size=undefined, at=[0, 0, 0], rotation=None,
        fill=1)
    w, h, d = take([assertPositive(v, "size", "boxPart") for v in assertVec3(size, "size", "boxPart")], 3)
    volume = w * h * d
    mass = densityOf(material) * assertPositive(fill, "fill", "boxPart") * volume
    k = mass / 12
    return makeBody(mass, slice_of(assertVec3(at, "at", "boxPart")), rotatedDiagonal(k * (h * h + d * d),
        k * (w * w + d * d), k * (w * w + h * h), rotation), volume)

def cylinderPart(opts):
    """Solid cylinder or tube along local +Y."""
    material, radius, innerRadius, length, at, rotation, fill = fields(opts, material=undefined, radius=undefined,
        innerRadius=0, length=undefined, at=[0, 0, 0], rotation=None, fill=1)
    assertPositive(radius, "radius", "cylinderPart")
    assertPositive(length, "length", "cylinderPart")
    if not (innerRadius >= 0 and innerRadius < radius):
        raise RangeError("cylinderPart: innerRadius must lie in [0, radius)")
    q2 = radius * radius + innerRadius * innerRadius
    volume = PI * (radius * radius - innerRadius * innerRadius) * length
    mass = densityOf(material) * assertPositive(fill, "fill", "cylinderPart") * volume
    side = mass * (3 * q2 + length * length) / 12
    return makeBody(mass, slice_of(assertVec3(at, "at", "cylinderPart")), rotatedDiagonal(side, mass * q2 / 2, side,
        rotation), volume)

def ellipsoidPart(opts):
    material, radii, at, rotation, fill = fields(opts, material=undefined, radii=undefined, at=[0, 0, 0], rotation=None,
        fill=1)
    a, b, c = take([assertPositive(v, "radii", "ellipsoidPart") for v in assertVec3(radii, "radii", "ellipsoidPart")],
        3)
    volume = div(4, 3) * PI * a * b * c
    mass = densityOf(material) * assertPositive(fill, "fill", "ellipsoidPart") * volume
    k = mass / 5
    return makeBody(mass, slice_of(assertVec3(at, "at", "ellipsoidPart")), rotatedDiagonal(k * (b * b + c * c),
        k * (a * a + c * c), k * (a * a + b * b), rotation), volume)

# Second moments [xx, yy, zz, xy, xz, yz] about the origin into a body about its centre of mass.
def bodyFromMoments(mass, sx, sy, sz, m, volume):
    cx = div(sx, mass)
    cy = div(sy, mass)
    cz = div(sz, mass)
    xx = m[0] - mass * cx * cx
    yy = m[1] - mass * cy * cy
    zz = m[2] - mass * cz * cz
    xy = m[3] - mass * cx * cy
    xz = m[4] - mass * cx * cz
    yz = m[5] - mass * cy * cz
    return makeBody(mass, [cx, cy, cz], [yy + zz, xx + zz, xx + yy, -xy, -xz, -yz], volume)

def composeBody(parts):
    """Combines bodies into one by the parallel-axis theorem."""
    if not isinstance(parts, list) or len(parts) == 0:
        raise RangeError("composeBody: at least one part is required")
    mass = 0
    volume = 0
    com = [0, 0, 0]
    for p in parts:
        assertPositive(p.mass, "part mass", "composeBody")
        mass += p.mass
        volume += p.volume or 0
        for k in range(3):
            com[k] += p.mass * p.com[k]
    for k in range(3):
        com[k] = div(com[k], mass)
    inertia = [0, 0, 0, 0, 0, 0]
    for p in parts:
        x = p.com[0] - com[0]
        y = p.com[1] - com[1]
        z = p.com[2] - com[2]
        inertia[0] += p.inertia[0] + p.mass * (y * y + z * z)
        inertia[1] += p.inertia[1] + p.mass * (x * x + z * z)
        inertia[2] += p.inertia[2] + p.mass * (x * x + y * y)
        inertia[3] += p.inertia[3] - p.mass * x * y
        inertia[4] += p.inertia[4] - p.mass * x * z
        inertia[5] += p.inertia[5] - p.mass * y * z
    return makeBody(mass, com, inertia, volume)

def inertiaAboutAxis(body, point, axis):
    """Moment of inertia (kg m^2) about the line through `point` along `axis`."""
    n = math.hypot(axis[0], axis[1], axis[2])
    assertPositive(n, "axis length", "inertiaAboutAxis")
    x = div(axis[0], n)
    y = div(axis[1], n)
    z = div(axis[2], n)
    I = body.inertia
    about = I[0] * x * x + I[1] * y * y + I[2] * z * z + 2 * (I[3] * x * y + I[4] * x * z + I[5] * y * z)
    dx = body.com[0] - point[0]
    dy = body.com[1] - point[1]
    dz = body.com[2] - point[2]
    along = dx * x + dy * y + dz * z
    return about + body.mass * (dx * dx + dy * dy + dz * dz - along * along)

def liquidPart(profile, fill, density=undefined):
    """Liquid standing in a vessel of revolution about local +Y. `profile` lists inner
    `[radius, y]` points from the floor up; `fill` in [0, 1] is the filled share of capacity.
    """
    if density is undefined:
        density = 998
    segments = 48
    if not isinstance(profile, list) or len(profile) < 2:
        raise RangeError("liquidPart: profile needs at least two [radius, y] points")
    y0 = profile[0][1]
    y1 = profile[len(profile) - 1][1]
    assertPositive(y1 - y0, "profile height", "liquidPart")
    def radiusAt(y):
        for i in range(1, len(profile)):
            if y <= profile[i][1]:
                ra, ya = take(js_at(profile, i - 1), 2)
                rb, yb = take(profile[i], 2)
                return rb if yb == ya else ra + div((rb - ra) * (y - ya), yb - ya)
        return profile[len(profile) - 1][0]
    dy = (y1 - y0) / segments
    slice = []
    capacity = 0
    for i in range(segments):
        r = radiusAt(y0 + (i + 0.5) * dy)
        slice.append(PI * r * r * dy)
        capacity += slice[i]
    left = clamp01(assertFinite(fill, "fill", "liquidPart")) * capacity
    parts = []
    level = y0
    i = 0
    while i < segments and left > 1e-15:
        share = min(1, div(left, slice[i]))
        if slice[i] > 1e-15:
            r = radiusAt(y0 + (i + 0.5) * dy)
            parts.append(cylinderPart(Obj(material=density, radius=max(r, 1e-6), length=dy * share, at=[0,
                y0 + (i + share / 2) * dy, 0])))
        level = y0 + (i + share) * dy
        left -= slice[i] * share
        i += 1
    return Obj(capacity=capacity, level=level, body=composeBody(parts) if len(parts) else None)

# ── 5. Overturning ───────────────────────────────────────────────────────────
def hullSign(hull):
    area = 0
    for i in range(len(hull)):
        a = hull[i]
        b = hull[rem(i + 1, len(hull))]
        area += a[0] * b[1] - b[0] * a[1]
    return 1 if area >= 0 else -1

def tipAngle(body, hull, supportY=undefined):
    """Static tip angle of a body on the convex support polygon `hull` (`[[x, z], ...]`) at height
    `supportY`. Returns the smallest angle in radians over all edges; negative when the centre of
    mass already projects outside. `direction` is the outward horizontal way it falls.
    """
    if supportY is undefined:
        supportY = 0
    if not isinstance(hull, list) or len(hull) < 3:
        return Obj(angle=0, inset=0, edge=-1, height=body.com[1] - supportY, direction=[0, 0])
    s = hullSign(hull)
    height = max(1e-9, body.com[1] - supportY)
    inset = math.inf
    edge = -1
    direction = [0, 0]
    for i in range(len(hull)):
        a = hull[i]
        b = hull[rem(i + 1, len(hull))]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len_ = math.hypot(dx, dz)
        if len_ < 1e-9:
            continue
        d = div(s * (dx * (body.com[2] - a[1]) - dz * (body.com[0] - a[0])), len_)
        if d < inset:
            inset = d
            edge = i
            direction = [div(s * dz, len_), div(-s * dx, len_)]
    return Obj(angle=math.atan2(inset, height), inset=inset, edge=edge, height=height, direction=direction)

def loadedTip(body, hull, loads=undefined, supportY=undefined):
    """Moment balance about every support edge under extra `loads` `[{ point, force }]` (newtons,
    +Y up). `margin` is restoring minus overturning moment in newton metres on the worst edge;
    the body stays put while it is positive.
    """
    if loads is undefined:
        loads = []
    if supportY is undefined:
        supportY = 0
    s = hullSign(hull)
    worst = Obj(margin=math.inf, restoring=0, overturning=0, edge=-1, direction=[0, 0])
    for i in range(len(hull)):
        a = hull[i]
        b = hull[rem(i + 1, len(hull))]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len_ = math.hypot(dx, dz)
        if len_ < 1e-9:
            continue
        ox = div(s * dz, len_)
        oz = div(-s * dx, len_)
        def inset(x, z, *_):
            return -((x - a[0]) * ox + (z - a[1]) * oz)
        restoring = body.mass * GRAVITY * inset(body.com[0], body.com[2])
        overturning = 0
        for load in loads:
            down = -load.force[1] * inset(load.point[0], load.point[2])
            push = (load.force[0] * ox + load.force[2] * oz) * (load.point[1] - supportY)
            if down >= 0:
                restoring += down
            else:
                overturning -= down
            if push >= 0:
                overturning += push
            else:
                restoring -= push
        margin = restoring - overturning
        if margin < worst.margin:
            worst = Obj(margin=margin, restoring=restoring, overturning=overturning, edge=i, direction=[ox, oz])
    return merge(worst, stable=worst.margin > 0)

def rearSeatLoad(backY):
    """Horizontal rear load of the seating standard for a back of height `backY` above the floor."""
    return 80 if backY >= 0.72 else 0.2857 * (1000 - backY * 1000)

def seatLoadCases(opts):
    """Overturning load cases for a non-swivel seat facing +Z (EN 1022 load table). The seat load sits
    60 mm inside the front or side edge for forward and sideways cases and at `loadZ` for the rear.
    """
    seatY, seatWidth, seatFrontZ, backY, loadZ = fields(opts, seatY=undefined, seatWidth=undefined,
        seatFrontZ=undefined, backY=None, loadZ=0)
    side = max(0, seatWidth / 2 - 0.06)
    cases = [Obj(name="forward", loads=[Obj(point=[0, seatY, seatFrontZ - 0.06], force=[0, -600, 20])]),
        Obj(name="left", loads=[Obj(point=[-side, seatY, loadZ], force=[-20, -600, 0])]), Obj(name="right",
        loads=[Obj(point=[side, seatY, loadZ], force=[20, -600, 0])])]
    if not nil(backY):
        cases.append(Obj(name="rear", loads=[Obj(point=[0, seatY, loadZ], force=[0, -600, 0]), Obj(point=[0, backY,
            loadZ], force=[0, 0, -rearSeatLoad(backY)])]))
    return cases

# ── 6. Pendulums and Damping ─────────────────────────────────────────────────
def pendulumPeriod(length):
    return 2 * PI * math.sqrt(assertPositive(length, "length", "pendulumPeriod") / GRAVITY)

def compoundPendulum(body, pivot, axis=undefined):
    """Small-angle period of a body hung from `pivot` and swinging about the horizontal `axis`.
    `length` is the pivot-to-centre distance, `equivalentLength` the matching simple pendulum.
    """
    if axis is undefined:
        axis = [1, 0, 0]
    inertia = inertiaAboutAxis(body, pivot, axis)
    n = math.hypot(axis[0], axis[1], axis[2])
    d = [body.com[0] - pivot[0], body.com[1] - pivot[1], body.com[2] - pivot[2]]
    along = div(d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2], n)
    length = math.sqrt(max(0, d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - along * along))
    assertPositive(length, "pivot-to-centre distance", "compoundPendulum")
    equivalentLength = div(inertia, body.mass * length)
    period = pendulumPeriod(equivalentLength)
    return Obj(period=period, omega=div(2 * PI, period), length=length, equivalentLength=equivalentLength,
        inertia=inertia)

def airDampingRatio(opts):
    """Damping ratio that air drag alone gives a swing of peak angle `amplitude`. Drag grows with
    speed squared, so the ratio is proportional to amplitude; `dragArea` is drag coefficient
    times frontal area (m^2).
    """
    mass, length, dragArea, amplitude = opts.mass, opts.length, opts.dragArea, opts.amplitude
    c = div(AIR_DENSITY * assertFinite(dragArea, "dragArea", "airDampingRatio") * length, 2 * assertPositive(mass,
        "mass", "airDampingRatio"))
    return 4 / (3 * PI) * c * abs(amplitude)

# Damping-ratio envelopes for suspended objects: air drag at the low end, hook and cable
# friction at the high end. Metal and crystal fixtures are nearly undamped and swing for
# minutes; the hand-carry value belongs to a held lantern, whose carrier absorbs the swing.
SUSPENSION_DAMPING = deepFreeze(Obj(metal=ASSUME(0.004, 0.0002, 0.012), glass=ASSUME(0.005, 0.0004, 0.015),
    paper=ASSUME(0.02, 0.005, 0.04), cord=ASSUME(0.012, 0.002, 0.03), hand=ASSUME(0.28, 0.15, 0.45)))

def swingAmplitude(t, opts):
    """Peak angle after time `t` under linear damping `zeta` plus the quadratic air term `airK`."""
    amplitude, omega, zeta, airK = fields(opts, amplitude=undefined, omega=undefined, zeta=0, airK=0)
    linear = math.exp(-zeta * omega * t)
    spent = div(1 - linear, zeta * omega) if zeta * omega > 1e-12 else t
    return div(amplitude * linear, 1 + airK * amplitude * spent)

def swingAngle(t, opts):
    """Free swing angle at time `t` from rest at `amplitude`; a pure function of its arguments."""
    amplitude, omega, zeta, airK, phase = fields(opts, amplitude=undefined, omega=undefined, zeta=0, airK=0, phase=0)
    if t <= 0:
        return amplitude * math.cos(phase)
    wd = omega * math.sqrt(max(0, 1 - zeta * zeta))
    return swingAmplitude(t, Obj(amplitude=amplitude, omega=omega, zeta=zeta, airK=airK)) * math.cos(wd * t + phase)

# ── 7. Hinges, Closers and Hand Forces ───────────────────────────────────────
# Door closer sizes: largest leaf width (m) and mass (kg), closing and opening moments (N m).
CLOSER_SIZES = deepFreeze([Obj(size=1, leafWidth=0.75, leafMass=20, closing=[9, 13], opening=26, src="EN1154"),
    Obj(size=2, leafWidth=0.85, leafMass=40, closing=[13, 18], opening=36, src="EN1154"), Obj(size=3, leafWidth=0.95,
    leafMass=60, closing=[18, 26], opening=47, src="EN1154"), Obj(size=4, leafWidth=1.1, leafMass=80, closing=[26, 37],
    opening=62, src="EN1154"), Obj(size=5, leafWidth=1.25, leafMass=100, closing=[37, 54], opening=83, src="EN1154"),
    Obj(size=6, leafWidth=1.4, leafMass=120, closing=[54, 87], opening=134, src="EN1154"), Obj(size=7, leafWidth=1.6,
    leafMass=160, closing=[87, 140], opening=215, src="EN1154")])

# Access limits on the force needed at the handle (N).
OPENING_FORCE_LIMITS = deepFreeze(Obj(interior=q(22.2, 0, 22.2, "spec", "ADA2010"), first30Degrees=q(30, 0, 30, "spec",
    "ADM2016"), from30To60Degrees=q(22.5, 0, 22.5, "spec", "ADM2016")))

def closerFor(leafWidth, leafMass):
    """Smallest closer that covers both the width and the mass of a leaf; `null` beyond size 7."""
    for c in CLOSER_SIZES:
        if leafWidth <= c.leafWidth + 1e-9 and leafMass <= c.leafMass + 1e-9:
            return c
    return None

def handleForce(moment, arm):
    """Force (N) at a hand `arm` metres from the hinge line that balances `moment` (N m)."""
    return div(assertFinite(moment, "moment", "handleForce"), assertPositive(arm, "arm", "handleForce"))

def swingDuration(opts):
    """Shortest rest-to-rest time (s) to swing `inertia` through `angle` when the hand can supply
    `moment` in either direction: accelerate for half the angle, then brake for the other half.
    """
    inertia, angle, moment, resisting = fields(opts, inertia=undefined, angle=undefined, moment=undefined, resisting=0)
    assertPositive(inertia, "inertia", "swingDuration")
    speedUp = div(assertPositive(moment - resisting, "net moment", "swingDuration"), inertia)
    slowDown = div(moment + resisting, inertia)
    peak = math.sqrt(div(2 * abs(angle) * speedUp * slowDown, speedUp + slowDown))
    return div(peak, speedUp) + div(peak, slowDown)

# ── 8. Variants ──────────────────────────────────────────────────────────────
# Interaction frames an object can declare through `tagAnchors` (see `anchors.js`).
ANCHOR_KINDS = freeze_data(["grips", "handle", "hinge", "slider", "revolve", "seat", "rest", "screen", "keyPlane",
    "page", "mouthpiece", "ember", "ash", "suspension", "ferrule", "vessel"])

OPENS = "hinge|slider|revolve"

# Frames each family owes a character. `a|b` accepts either. Forms override their family.
FAMILY_ANCHORS = deepFreeze(Obj(chair=Obj(overall=["seat"]), sofa=Obj(overall=["seat"]), table=Obj(overall=["rest"]),
    vessel=Obj(overall=["vessel"], filled=["grips"]), chandelier=Obj(overall=["suspension"]),
    screen=Obj(overall=["screen"], laptop=["screen", "keyPlane", "hinge"], handheld=["screen", "grips"]),
    book=Obj(overall=["grips"], open=["page"], row=[]), door=Obj(overall=[OPENS, "handle"], revolving=["revolve"]),
    window=Obj(overall=[], casement=["hinge", "handle"], sash=["slider", "handle"]), smoking=Obj(overall=[],
    cigar=["mouthpiece", "ember", "grips"], cigarette=["mouthpiece", "ember", "grips"], pipe=["mouthpiece", "ember",
    "grips"], lighter=["grips", "ember"]), stick=Obj(overall=["grips", "ferrule"]), lamp=Obj(overall=[], hand=["grips",
    "suspension"])))

def requiredAnchors(row):
    """Frame names a variant row must expose: its own `anchors` list, or its form's or family's."""
    if truthy(row.anchors):
        return row.anchors
    entry = FAMILY_ANCHORS[row.family] if own(FAMILY_ANCHORS, row.family) else None
    if not entry:
        return []
    return entry[row.form] if not nil(row.form) and own(entry, row.form) else entry.overall

def designRow(opts):
    """Row for a factory whose size and mass come from its own default geometry: `size` is
    `[w, d, h]` and `kg` the mass measured from its meshes, held within a factor of about 1.4.
    """
    size = opts.size
    kg = opts.kg
    range_ = opts.range
    row = omit(opts, "size", "kg", "range")
    return merge(Obj(status="reconstruction", src=["DESIGN"]), row, dims=merge(Obj(w=size[0], d=size[1], h=size[2],
        basis="calc", src="DESIGN"), Obj(range=range_) if range_ else Obj()), mass=Obj(value=kg, lo=kg * 0.7,
        hi=kg * 1.4, basis="calc", src="DESIGN"))

VARIANT_STATUS = freeze_data(["original", "revival", "replica", "reconstruction", "speculative"])
BODY_MODES = freeze_data(["solid", "shell", "skip"])

ID_RE = Regex("^[a-z][a-z0-9]*\\.[a-z][a-z0-9_]*$")
SLUG_RE = Regex("^[a-z][a-z0-9_]*$")

def isNumber(v, *_):
    return is_number(v) and is_finite(v)

def isRange(r):
    return isinstance(r, list) and len(r) == 2 and every(r, isNumber) and r[0] > 0 and r[0] <= r[1]

def own(o=undefined, k=undefined):
    return has_own(o, k)

def checkBodyRule(rule, where, errors):
    if not rule or not is_object(rule):
        errors.append(f"{text(where)} must be an object")
        return
    mode = default(get(rule, "mode"), "solid")
    if not includes(BODY_MODES, mode):
        errors.append(f"{text(where)}.mode \"{text(mode)}\" is unknown")
    if get(rule, "material") is not undefined and not is_number(get(rule, "material")) and not materialKeyOf(get(rule,
            "material")):
        errors.append(f"{text(where)}.material \"{text(get(rule, "material"))}\" is not in the registry")
    if get(rule, "density") is not undefined and not get(rule, "density") > 0:
        errors.append(f"{text(where)}.density must be positive")
    if get(rule, "fill") is not undefined and not (get(rule, "fill") > 0 and get(rule, "fill") <= 1):
        errors.append(f"{text(where)}.fill must lie in (0, 1]")
    if mode == "shell" and not get(rule, "thickness") > 0:
        errors.append(f"{text(where)}.thickness is required for a shell")

def validateVariant(row, opts=undefined):
    """Checks one variant row and returns `{ ok, errors }`. Required fields:
    `id` (`family.variant`), `family`, `label`, `eraStart`, `eraEnd` (signed years, `null` when
    still made), `culture[]`, `style`, `status`, `dims { w, d, h, basis, src }`, `materials[]`,
    `mass { value, lo, hi, basis, src }`, `src[]`. Optional: `form`, `region`, `seatY`,
    `dims.range`, `factory`, `options`, `anchors` (replaces the family's required frames),
    `body` (mesh rules for `measureBody`), `tipMin` (radians), `note`.
    """
    opts = default(opts, Obj())
    sources = opts.sources
    if sources is undefined:
        sources = None
    errors = []
    def fail(m, *_):
        errors.append(m)
    if not row or not is_object(row):
        return Obj(ok=False, errors=["row must be an object"])
    def knownSource(key):
        return isinstance(key, str) and resolveSource(key, sources) is not None

    if not isinstance(get(row, "id"), str) or not ID_RE.test(get(row, "id")):
        fail(f"id \"{text(get(row, "id"))}\" must read family.variant in lower case")
    elif js_at(split(get(row, "id"), "."), 0) != get(row, "family"):
        fail(f"id \"{text(get(row, "id"))}\" does not start with family \"{text(get(row, "family"))}\"")
    family = FAMILY_BANDS[get(row, "family")] if own(FAMILY_BANDS, get(row, "family")) else None
    if not family:
        fail(f"family \"{text(get(row, "family"))}\" is unknown")
    if not nil(get(row, "form")) and family and not own(family.forms, get(row, "form")):
        fail(f"form \"{text(get(row, "form"))}\" is not defined for {text(get(row, "family"))}")
    if not isinstance(get(row, "label"), str) or not get(row, "label").strip():
        fail("label is required")

    if not is_integer(get(row, "eraStart")) or get(row, "eraStart") == 0:
        fail("eraStart must be a signed year; there is no year 0")
    if get(row, "eraEnd") is not None and (not is_integer(get(row, "eraEnd")) or get(row, "eraEnd") == 0):
        fail("eraEnd must be a signed year or null")
    if is_integer(get(row, "eraStart")) and is_integer(get(row, "eraEnd")) and get(row, "eraEnd") < get(row,
            "eraStart"):
        fail("eraEnd precedes eraStart")
    if not isinstance(get(row, "culture"), list) or not js_length(get(row, "culture")) or not all(SLUG_RE.test(c)
            for c in get(row, "culture")):
        fail("culture must list at least one lower-case slug")
    if not isinstance(get(row, "style"), str) or not SLUG_RE.test(get(row, "style")):
        fail("style must be a lower-case slug")
    if not includes(VARIANT_STATUS, get(row, "status")):
        fail(f"status \"{text(get(row, "status"))}\" must be one of {join(VARIANT_STATUS, ", ")}")

    dims = get(row, "dims") or Obj()
    dimsOk = all(isNumber(dims[k]) and dims[k] > 0 for k in ["w", "d", "h"])
    if not dimsOk:
        fail("dims needs positive w, d and h in metres")
    if not includes(BASIS, dims.basis):
        fail(f"dims.basis \"{text(dims.basis)}\" is unknown")
    if not knownSource(dims.src):
        fail(f"dims.src \"{text(dims.src)}\" does not resolve")
    if dims.range is not undefined:
        for k in keys(dims.range):
            if not k in ("w", "d", "h",) or not isRange(js_at(dims.range, k)):
                fail(f"dims.range.{text(k)} must be an ordered positive pair")
            elif dimsOk and not inBand(js_at(dims, k), js_at(dims.range, k), 1e-6):
                fail(f"dims.{text(k)} lies outside dims.range.{text(k)}")

    mass = get(row, "mass") if truthy(get(row, "mass")) else Obj()
    massOk = all(isNumber(mass[k]) and mass[k] > 0 for k in ["value", "lo",
        "hi"]) and mass.lo <= mass.value and mass.value <= mass.hi
    if not massOk:
        fail("mass needs positive lo <= value <= hi in kilograms")
    if not includes(BASIS, mass.basis):
        fail(f"mass.basis \"{text(mass.basis)}\" is unknown")
    if not knownSource(mass.src):
        fail(f"mass.src \"{text(mass.src)}\" does not resolve")

    if not isinstance(get(row, "materials"), list) or not js_length(get(row, "materials")):
        fail("materials must list at least one registry key")
    else:
        for m in get(row, "materials"):
            if not own(MATERIALS, m):
                fail(f"material \"{text(m)}\" is not in the registry")
    if not isinstance(get(row, "src"), list) or not js_length(get(row, "src")):
        fail("src must list at least one source key")
    else:
        for s in get(row, "src"):
            if not knownSource(s):
                fail(f"source \"{text(s)}\" does not resolve")

    if get(row, "seatY") is not undefined and not (isNumber(get(row, "seatY")) and get(row, "seatY") >= 0):
        fail("seatY must be a height in metres")
    if get(row, "tipMin") is not undefined and not (isNumber(get(row, "tipMin")) and get(row, "tipMin") >= 0):
        fail("tipMin must be an angle in radians")
    if get(row, "factory") is not undefined and not Regex("^create[A-Z]\\w*$").test(get(row, "factory")):
        fail(f"factory \"{text(get(row, "factory"))}\" must name a create* function")
    if get(row, "anchors") is not undefined and not (isinstance(get(row, "anchors"), list) and all(isinstance(a,
            str) and all(includes(ANCHOR_KINDS, k) for k in split(a, "|")) for a in get(row, "anchors"))):
        fail(f"anchors must list frame names from {join(ANCHOR_KINDS, ", ")}")
    if get(row, "body") is not undefined:
        if get(row, "body").fallback is not undefined and not materialKeyOf(get(row, "body").fallback):
            fail(f"body.fallback \"{text(get(row, "body").fallback)}\" is not in the registry")
        for group in ["mesh", "material"]:
            for name, rule in entries(js_at(get(row, "body"), group) or Obj()):
                checkBodyRule(rule, f"body.{text(group)}.{text(name or "(unnamed)")}", errors)

    if family and dimsOk and massOk and (nil(get(row, "form")) or own(family.forms, get(row, "form"))):
        b = familyBand(get(row, "family"), default(get(row, "form"), None))
        for k in ["w", "d", "h"]:
            if not inBand(dims[k], b[k]):
                fail(f"dims.{text(k)} {text(dims[k])} m is outside the {text(get(row, "family"))}{f".{text(get(row, "form"))}" if get(row, "form") else ""} band [{join(b[k], ", ")}]")
        if not inBand(mass.value, b.mass):
            fail(f"mass {text(mass.value)} kg is outside the band [{join(b.mass, ", ")}]")
        bulk = div(mass.value, dims.w * dims.d * dims.h)
        if not inBand(bulk, b.bulk):
            fail(f"bulk density {fixed(bulk, 1)} kg/m^3 is outside the band [{join(b.bulk, ", ")}]")
        if get(row, "seatY") is not undefined and truthy(b.seatY) and not inBand(get(row, "seatY"), b.seatY):
            fail(f"seatY {text(get(row, "seatY"))} m is outside the band [{join(b.seatY, ", ")}]")
    return Obj(ok=len(errors) == 0, errors=errors)

def defineVariants(rows, opts=undefined):
    """Validates, keys by id and deep-freezes a catalog's variant rows. Catalog modules export the
    result as `*_VARIANTS`; extra citations go in `sources` and should be exported alongside.
    """
    opts = default(opts, Obj())
    sources = opts.sources
    if sources is undefined:
        sources = None
    table = Obj()
    problems = []
    for row in rows:
        src = validateVariant(row, Obj(sources=sources))
        ok, errors = src.ok, src.errors
        if not ok:
            problems.append(f"{text(get(row, "id"))}: {join(errors, "; ")}")
        elif own(table, row.id):
            problems.append(f"{text(row.id)}: duplicate id")
        else:
            table[row.id] = row
    if len(problems):
        raise RangeError(f"defineVariants: {join(problems, " | ")}")
    return deepFreeze(table)

def collectVariants(*modules):
    """Merges every `*_VARIANTS` export found in the given modules. Throws on a duplicate id."""
    modules = list(modules)
    out = Obj()
    for mod in modules:
        for name in sort(keys(mod)):
            if not name.endswith("_VARIANTS"):
                continue
            for id, row in entries(js_at(mod, name)):
                if own(out, id) and js_at(out, id) != row:
                    raise RangeError(f"collectVariants: duplicate id \"{text(id)}\"")
                out[id] = row
    return out

def queryVariants(table, opts=undefined):
    """Rows matching every given filter, sorted by id. `era` is a year or `[from, to]` and matches
    rows whose span overlaps it; `family`, `form`, `culture`, `style` and `status` take one value
    or a list.
    """
    family, form, era, culture, style, status, factory = opts.family, opts.form, opts.era, opts.culture, opts.style, opts.status, opts.factory
    def any_(want):
        return None if want is undefined else want if isinstance(want, list) else [want]
    families = any_(family)
    forms = any_(form)
    cultures = any_(culture)
    styles = any_(style)
    statuses = any_(status)
    factories = any_(factory)
    span = None if era is undefined else era if isinstance(era, list) else [era, era]
    if truthy(span) and not (isNumber(span[0]) and isNumber(span[1]) and span[0] <= span[1]):
        raise RangeError("queryVariants: era must be a year or an ordered pair")
    return sort([v for v in values(table) if (not truthy(families) or includes(families,
        v.family)) and (not truthy(forms) or includes(forms, default(v.form, None))) and (not truthy(styles)
        or includes(styles, v.style)) and (not truthy(statuses) or includes(statuses,
        v.status)) and (not truthy(factories) or includes(factories, v.factory)) and (not truthy(cultures)
        or any(includes(v.culture, c) for c in cultures)) and (not truthy(span) or v.eraStart <= span[1]
        and (v.eraEnd is None or v.eraEnd >= span[0]))], lambda a, b: -1 if a.id < b.id else 1 if a.id > b.id else 0)

def variantsByFamily(table, family):
    return queryVariants(table, Obj(family=family))

def variantsByEra(table, from_, to=undefined):
    if to is undefined:
        to = from_
    return queryVariants(table, Obj(era=[from_, to]))

def variantsByCulture(table, culture):
    return queryVariants(table, Obj(culture=culture))

def variantsByStyle(table, style):
    return queryVariants(table, Obj(style=style))


# Written by hand: numpy vectorization of solidMeshPart and shellMeshPart.
import numpy as _np


def solidMeshPart(tris, material, fill=undefined):
    """Body enclosed by a closed, outward-wound triangle soup `[x, y, z, ...]` (Mirtich 1996)."""
    if fill is undefined:
        fill = 1
    arr = _np.asarray(tris, dtype=_np.float64)
    n = (arr.size // 9) * 9
    if n == 0:
        raise RangeError("solidMeshPart: mesh must be closed and wound outward (signed volume 0)")
    t = arr.ravel()[:n].reshape(-1, 3, 3)
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    ax, ay, az = a[:, 0], a[:, 1], a[:, 2]
    bx, by, bz = b[:, 0], b[:, 1], b[:, 2]
    cx, cy, cz = c[:, 0], c[:, 1], c[:, 2]
    det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    e = a + b + c
    v6 = float(det.sum())
    volume = v6 / 6.0
    if not volume > 0:
        raise RangeError(f"solidMeshPart: mesh must be closed and wound outward (signed volume {text(volume)})")
    sx = float((det * e[:, 0]).sum())
    sy = float((det * e[:, 1]).sum())
    sz = float((det * e[:, 2]).sum())
    ex, ey, ez = e[:, 0], e[:, 1], e[:, 2]
    rho = densityOf(material) * assertPositive(fill, "fill", "solidMeshPart")
    scale = rho / 120.0
    m = [
        float((det * (ax * ax + bx * bx + cx * cx + ex * ex)).sum()) * scale,
        float((det * (ay * ay + by * by + cy * cy + ey * ey)).sum()) * scale,
        float((det * (az * az + bz * bz + cz * cz + ez * ez)).sum()) * scale,
        float((det * (ax * ay + bx * by + cx * cy + ex * ey)).sum()) * scale,
        float((det * (ax * az + bx * bz + cx * cz + ex * ez)).sum()) * scale,
        float((det * (ay * az + by * bz + cy * cz + ey * ez)).sum()) * scale,
    ]
    return bodyFromMoments(rho * volume, rho * sx / 24.0, rho * sy / 24.0, rho * sz / 24.0, m, volume)


def shellMeshPart(tris, material, thickness):
    """Thin shell of constant `thickness` laid on a triangle soup."""
    assertPositive(thickness, "thickness", "shellMeshPart")
    arr = _np.asarray(tris, dtype=_np.float64)
    n = (arr.size // 9) * 9
    if n == 0:
        raise RangeError("shellMeshPart: mesh has no surface area")
    t = arr.ravel()[:n].reshape(-1, 3, 3)
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    area_v = _np.linalg.norm(_np.cross(b - a, c - a), axis=1) * 0.5
    area = float(area_v.sum())
    if not area > 0:
        raise RangeError("shellMeshPart: mesh has no surface area")
    e = a + b + c
    sx = float((area_v * e[:, 0]).sum()) / 3.0
    sy = float((area_v * e[:, 1]).sum()) / 3.0
    sz = float((area_v * e[:, 2]).sum()) / 3.0
    ax, ay, az = a[:, 0], a[:, 1], a[:, 2]
    bx, by, bz = b[:, 0], b[:, 1], b[:, 2]
    cx, cy, cz = c[:, 0], c[:, 1], c[:, 2]
    ex, ey, ez = e[:, 0], e[:, 1], e[:, 2]
    k = densityOf(material) * thickness
    scale = k / 12.0
    m = [
        float((area_v * (ax * ax + bx * bx + cx * cx + ex * ex)).sum()) * scale,
        float((area_v * (ay * ay + by * by + cy * cy + ey * ey)).sum()) * scale,
        float((area_v * (az * az + bz * bz + cz * cz + ez * ez)).sum()) * scale,
        float((area_v * (ax * ay + bx * by + cx * cy + ex * ey)).sum()) * scale,
        float((area_v * (ax * az + bx * bz + cx * cz + ex * ez)).sum()) * scale,
        float((area_v * (ay * az + by * bz + cy * cz + ey * ez)).sum()) * scale,
    ]
    return bodyFromMoments(k * area, k * sx, k * sy, k * sz, m, area * thickness)
