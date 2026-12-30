# SPDX-License-Identifier: MIT
# Translated from src/library/index.js. Do not edit.
"""NEngine Procedural Library Barrel

Exports architectural shells, sculptural trees, 14 ergonomic auto-tagged furniture
items, 25+ tactile props and precision instruments, and safe surface placement.
"""
from .common import (resetUidCounter, uid, seat, solidBox, solidSpan, expose, markDynamic, gripAnchor)

from .physical import (GRAVITY, AIR_DENSITY, BASIS, SOURCES, resolveSource, paneTransmission, MATERIALS,
    MATERIAL_ALIASES, materialKeyOf, getMaterial, FRICTION, frictionBetween, FAMILY_BANDS, familyBand, inBand,
    densityOf, boxPart, cylinderPart, ellipsoidPart, solidMeshPart, shellMeshPart, composeBody, inertiaAboutAxis,
    liquidPart, tipAngle, loadedTip, rearSeatLoad, seatLoadCases, pendulumPeriod, compoundPendulum, airDampingRatio,
    SUSPENSION_DAMPING, swingAmplitude, swingAngle, CLOSER_SIZES, OPENING_FORCE_LIMITS, closerFor, handleForce,
    swingDuration, ANCHOR_KINDS, requiredAnchors, designRow, VARIANT_STATUS, BODY_MODES, validateVariant,
    defineVariants, collectVariants, queryVariants, variantsByFamily, variantsByEra, variantsByCulture, variantsByStyle)

from .bodies import (eachOwnMesh, measureBody, bodySpec)

from .softness import (SOFTNESS_TABLE, SOFTNESS_SOURCES, SOFTNESS_LEVEL_NAMES, BEND_LEVEL_NAMES, softnessOf,
    softnessLevel, bendLevel, bendingLength, giveUnder, complianceOf, shareOfYield, splitDepth, markWidth, ovalOf,
    lipHeight, depthLeft, limitOf)

from .soft_press import (SOFT_CONTACT_SHAPES, pressSoft, prepareSoft, softInfoOf, seatSinkOf, isSoftThing,
    softTargetsOf, sampleSoftRestHeight, sampleSoftSurfaceWorldY, createPillow, createFloorCushion, createPouf,
    createBeanBag, createFeatherBed)

from .anchors import (tagAnchors, anchorsOf, eachAnchor, frameErrors, anchorPoint, anchorAxis, anchorPose)

from .placement import (resolveSurface, placePropSafely, stackProp)

from .street_service import (STREET_SERVICE_CATALOG, STREET_SERVICE_VARIANTS, createStreetShelter, createServiceTrolley,
    createLiddedBox)

from .courtyard import (COURTYARD_CATALOG, COURTYARD_VARIANTS, createCourtyardArcade, createTimberShopfront,
    createWallFountain)
from .harbour_optics import (installHarbourOptics)
from .sea_surface import (createSeaSurface, createSeaField, SEA_PRESETS)
from .drinkware import (DRINKWARE, createCup, createCarafe)
from .ship_wake import (createShipWake)
from .istanbul_ferries import (createIstanbulFerry, ISTANBUL_FERRIES)
from .double_ended_ferry import (createDoubleEndedFerry, KUCUKSU)
from .iett import (createIETTBus, IETT_BUSES, planBusTrip)
from .flags import (createFlag)
from .roof_metal import (createRoofMetal)
from .karakoy_terminal import (createKarakoyTerminal, KARAKOY_TERMINAL, KARAKOY_PLAN)
from .karakoy import (createKarakoyWaterfront)
from .karakoy_stalls import (createQuayNewsstand, createSimitCart)
from .ships import (createShip, SHIPS)
from .ferry_pier import (createFerryPier, createHarbourBeacon, createChannelBuoy)
from .road_transport import (createRoadTransport, ROAD_TRANSPORT, planRoadTrip)

from .architecture import (BASE_DROP, createStudyShell, createLectureHallShell, createGlassCorridorShell,
    createVaultedArchiveShell, createSandstoneDaisShell, createSculpturalTree, createTwilightGroveShell,
    ARCHITECTURE_CATALOG)

from .outdoor import (createCobblestonePaving, createFlagstonePath, createStreetLamp, createParkBench,
    createStoneFountain, createIronFenceSection, createSidewalkBistroSet, createStreetBollard, createStonePlanterBox,
    createShopAwning, createVintageMailbox, createStreetSignpost, createCurbSection, OUTDOOR_CATALOG)

from .furniture import (KNEE_CLEARANCE_MIN, createExecutiveDesk, createSeminarTable, createDraftingBench,
    createWorkbench, createStudyChair, createArmchair, createLectureStool, createHoverChair, createBookcase,
    createVitrineCase, createDrawerCabinet, createLectern, createSpecimenPedestal, createHingedDoor, pairChairToDesk,
    FURNITURE_CATALOG, FURNITURE_VARIANTS)

from .props import (createBankerLamp, createTallowCandle, createVictorianGasLamp, createEmberLantern,
    createManuscriptFolio, createFountainPen, createTypewriter, createCoffeeCupAndSaucer, createBookStack,
    createBookRow, createClayTablet, createPocketWatch, PROP_CATALOG, PROP_VARIANTS)

from .instruments import (createBrassScales, createMarbleFunnelCounter, createRelayBoard, createTuningFork, genevaAngle,
    createGenevaTapeMechanism, createPolygraphDrum, createRecursiveBinHopper, createChevalOpticalMirror,
    createChessTableSet, createToleranceGimbal, createCeilingOculus, createPianoKeyFacade, createHandCrankAutomaton,
    INSTRUMENT_CATALOG, INSTRUMENT_VARIANTS)

from .organics import (createBotanicalTree, createPottedBotanical, createReedCluster, createWaterRippleSurface,
    createLivingFlameAndEmbers, createSunbeamDustMotes, createLinenCurtain, createTwilightFlyers, ORGANICS_CATALOG)

from .botanical_extended import (getNeutralFoliageTexture, FOLIAGE_HUE_LEVELS, SEASON_HUE_ALIASES, resolvePlantPalette,
    createClimbingVine, createWindowPlanterBox, createHedgeRow, createFloweringShrub, createMonsteraPlanter,
    createIndoorPalm, BOTANICAL_EXTENDED_CATALOG)

from .mechanisms import (createVoidConveyor, createUnderfloorDrive, createWallGearTrain, createOverheadLineShaft,
    createHoodedFeedChute, createDifferentialAssembly, createCamRockerDrive, MECHANISMS_CATALOG)

from .screens import (WHITE_POINTS, whiteToLinear, REFERENCE_WHITE, tubeSagitta, POWER_MODELS, evalDisplayPower,
    CONTENT_MODES, SOFT_KEYS, createDisplayFace, displayInfo, tagScreenEmitter, screenEmitterOf, adaptScreenExposure,
    createScreenLight, createDisplay, createProjectionScreen, SCREENS_CATALOG, SCREEN_SOURCES, SCREEN_VARIANTS)

from .devices import (KEY_UNIT, touchTypingFinger, createKeyField, createKeyboard, createPortableTypewriter,
    createLaptop, createHandheld, createDeskTelephone, createMouse, createTrackpad, createRemoteControl,
    DEVICES_CATALOG, DEVICE_SOURCES, DEVICE_VARIANTS)

from .written_media import (createCodex, createCoilNotebook, createSheaf, rollRadius, createScroll, createNewspaper,
    createInscribedClay, createWaxTablets, createIndexCardBox, WRITTEN_CATALOG, WRITTEN_SOURCES, WRITTEN_VARIANTS)

from .writing_instruments import (createWritingInstrument, poseInstrument, shaftDirection, createInkwell,
    createBoardEraser, WRITING_PACE, cursiveStrokes, TRACE_LIMIT, createInkTrace, WRITING_CATALOG, WRITING_SOURCES,
    WRITING_VARIANTS)

from ..validation.media_interfaces import (MEDIA_VIOLATION_CODES, MEDIA_LIMITS, auditMediaInterfaces)

from .strings import (createUprightBass, createParlorGuitar)

from .music_instruments import (createUprightPiano, createPianoBench, createJazzDrumKit, createDrumThrone,
    createDrumstick, createBrassHorn, createTrumpet, createSaxophone, createBowedString, createViolin, createCello,
    createBow, createMusicStand, createVintageMicStand, MUSIC_INSTRUMENT_CATALOG)

from .venue import (createParquet, createWovenRug, createFramedPortrait, createCoatStand, createJukebox,
    createCashRegister, createRotaryPhone, VENUE_CATALOG, VENUE_VARIANTS)

from .vapor import (createVaporPlume)

from .doors import (createDoor, createCabinetUnit, createDrawerUnit, DOOR_CATALOG, DOOR_VARIANTS, DOOR_SOURCES)

from .windows import (createWindow, WINDOW_CATALOG, WINDOW_VARIANTS, WINDOW_SOURCES)

from .wall_controls import (createWallControl, WALL_CONTROL_CATALOG, WALL_CONTROL_VARIANTS, WALL_CONTROL_SOURCES)

from .drapery import (createDrape)

from .glass_light import (createGlassLight, floorOf, glazingOf, transmissionMap)

from .operation_guide import (BODY_SHARES, guideOperation, guideState)

from .openings import (OPERATION_CODES, operationOf, planOperation, driveOperation, operationSeconds, openingsOf,
    fitOpening, masonryOverlap, declareSweep, auditOperation)

from .hospitality import (createBottleShelf, createBottle, createSnackDish, createTumbler, createAshtray,
    createShadedTableLamp, HOSPITALITY_VARIANTS)

from .seating.index import (createEgyptianFoldingStool, createLionLegChair, createKlismos, createIronCurule,
    createHorseshoeFoldingChair, createSavonarola, createGlastonbury, createWindsor, createChippendale, createAsesedwa,
    createMilkingStool, createShakerChair, createLadderRocker, createBentwoodChair, createTubChair,
    createStrapTubeChair, createPavilionChair, createShellLounge, createShellOttoman, createSCantilever, createZaisu,
    createTaskChair, createKnottedChair, createLoopBarStool, createRomanCouch, createLuohanBed, createCassapanca,
    createBackedBench, createPanelledSettle, createCamelbackSettee, createCanedDaybed, createChaiseLongue,
    createGrecianCouch, createOttomanDivan, createCharpai, createIronGardenBench, createChurchPew, createTubeChaise,
    createSteelDaybed, createChesterfield, createFoamWedge, createKangTable, createArtNouveauDesk, createRoundTable,
    createAccessibleTable, createSeatedCounter, createStandingDesk, FLOOR_LAP_CLEARANCE, SEATING_FINISHES, scaleRange,
    SEATING_SOURCES, SEATING_CATALOG, createSeating, querySeating, pairSeating, stanceFor, rockingMotion, rockAngle,
    withSitter, auditSeatPlaces)
from .arch_kit import *
from .arch_compose import *

from .element_marks import *
from .weather_elements import *
from .water_elements import *
from .fire_elements import *
from .ground_elements import *
from .snow_cover import (createSnowCover)
from .terrain.index import *
from .settings_outdoor.index import *

from .vessels.index import (createVessel, createAmphoraStand, arrangeStems, placeVesselSafely, vesselStability,
    createLiquidBody, levelLiquid, pourAngle, sliceVessel, volumeUnder, STEM_KINDS, VESSEL_SOURCES, VESSEL_VARIANTS,
    VESSEL_CATALOG, VESSEL_KEYS)

from .hanging_lights.index import (createHangingLight, createCandleHolder, planHang, hangFixture, planSwing,
    lightSpread, limitNearLight, nearLightGlsl, applyLean, REFERENCE_SWING, HEAD_CLEARANCE, TABLE_CLEARANCE,
    CANDLE_BURN, candleBurnRate, LIGHTING_TIMES, filamentStart, tubeStart, LIGHT_FIXTURE_SOURCES,
    HANGING_LIGHT_VARIANTS, HANGING_LIGHT_CATALOG, HANGING_LIGHT_KEYS, CANDLE_HOLDER_SOURCES, CANDLE_HOLDER_VARIANTS,
    CANDLE_HOLDER_CATALOG, CANDLE_HOLDER_KEYS)

from .sweep import (arcPoints, sweepTube)

from .burning import (BURN_EVENTS, BURN_MODEL, ASH_LIMITS, MATCH_MODEL, LIGHTER_MODEL, planBurn, createBurnState,
    evalBurn, burnRate, createMatchState, evalMatch, createLighterState, evalLighter)

from .smoke import (SMOKE_SOURCES, SMOKE_LIMITS, PLUME_DEFAULTS, CLOUD_DEFAULTS, createSmokeSample, plumeRise,
    cloudFront, cloudFade, createTipPlume, createExhaledCloud, SMOKE_CATALOG)

from .smoking import (SMOKING_SOURCES, coalLevel, MATCH_LENGTH, createCigar, createCigarette, createCigaretteHolder,
    createPipe, createSmokersAshtray, createMatch, createMatchbox, createFlintLighter, createCigarCutter,
    createPipeTamper, createTobaccoPouch, createCigarBox, createCigaretteCase, SMOKING_VARIANTS, SMOKING_CATALOG,
    createSmokingArticle)

from .sticks import (STICK_SOURCES, DRESS_CANE_SPAN, fitStickLength, createStick, createCaneStand, STICK_VARIANTS,
    STICK_CATALOG)

from .cleaning import (createBroom, fitBroom, createDustpan, fitDustpan, createLitter, CLEANING_CATALOG)

from .settings_indoor import (createRomanAtriumSetting, createMedievalScriptoriumSetting, createGothicNaveBaySetting,
    createRenaissanceStudioloSetting, createOttomanMedreseSetting, createJapaneseWashitsuSetting,
    createEnlightenmentSalonSetting, createLineShaftFactorySetting, createModernistPavilionSetting,
    createComputerLab1980sSetting, INDOOR_SETTINGS_CATALOG, INDOOR_SETTINGS_META, INDOOR_SETTINGS_KEYS,
    createIndoorSetting, queryIndoorSettings, auditSettingEra)

from .board_games import (createBackgammonSet, readDie, DIE_FACES, BACKGAMMON_BAR, BOARD_GAME_CATALOG)
from .sports import (createFootball, SPORTS_CATALOG)
from .grooming import (createHairScissors, createComb, GROOMING_CATALOG)

from .footwear import (FOOTWEAR_CATALOG, FOOTWEAR_KINDS, LAST_LENGTH, createFootwear, createFootwearPair,
    footwearGeometry, footwearMaterials)

from .surface_craft import (clearSurfaceCraftCache, getSurfaceCraftCacheSize, WOOD_SPECIES, createWoodCraftTexture,
    makeWoodMaterial, STONE_STYLES, createStoneCraftTexture, makeStoneMaterial, TEXTILE_TYPES, MARBLING_STYLES,
    createTextileCraftTexture, makeTextileMaterial, makeLeatherBlotterMaterial, METAL_PATINAS, createMetalPatinaTexture,
    makeMetalPatinaMaterial, createEndbandTexture, createPageEdgesTexture, SPINE_GRAMMARS, computeBandPositions,
    createBookSpineTexture, createBookCoverTexture)

from .artisan_books import (ARTISAN_BOOK_SOURCES, ARTISAN_BOOK_ARCHIVE, ARTISAN_BOOK_STYLES, ARTISAN_BOOK_VARIANTS,
    ARTISAN_BOOK_CATALOG, resolveBookEra, stylesForYear, createArtisanBook, createVariedBookRow, createVariedBookStack,
    auditBooksEra)

from .artisan_tables import (ARTISAN_TABLE_SOURCES, ARTISAN_TABLE_STYLES, ARTISAN_TABLE_CATALOG, ARTISAN_TABLE_VARIANTS,
    createGothicWritingDesk, createArtisanTable)

from .birds import (BIRD_DEFAULT_POSE, BIRD_CATALOG, createPerchingBird, createRaven)

from .sculptures import (SCULPTURE_SOURCES, SCULPTURE_CATALOG, SCULPTURE_VARIANTS, createClassicalBust)

from .clocks import (CLOCK_SOURCES, CLOCK_CATALOG, CLOCK_VARIANTS, createPendulumClock)

from .gothic_study import (GOTHIC_STUDY_SOURCES, GOTHIC_STUDY_CATALOG, GOTHIC_STUDY_VARIANTS,
    createGothicCasementWindow, createGothicBookcase, createGothicFireplace, createWaxSealKit,
    createDrippingChamberstick, createLooseFloorboard, createParlorOilLamp, createGothicCandelabrum,
    createGothicWallSconce)

from .bags import (BAG_CATALOG, BAG_SOURCES, BAG_VARIANTS, createShoppingBag, createSuitcase, createBackpack,
    createUmbrella, createCardboardBox, createCarryBox)

from .vehicles import (VEHICLE_CATALOG, VEHICLE_VARIANTS, createBicycle, createHandcart, createTramCar, createRowboat,
    createParkedCar, createHorseCarriage, createMotorScooter, createDeliveryVan, createCityBus, createHarborLaunch,
    createVehicle)

from .railways import (RAILWAY_TYPES, RAILWAY_SPECS, RAILWAY_SOURCES, RAILWAY_VARIANTS, RAILWAY_CATALOG,
    createRailwayTrack, sampleRailway)

from .trains import (TRAIN_SOURCES, TRAIN_VARIANTS, TRAIN_CATALOG, createSteamLocomotive, createCoalTender,
    createElectricTrain, createHeritageElectricLoco, createPassengerCoach, createFreightWagon, createTrainConsist)

from .pass_points import (PASS_POINT_RULES, passPointsOf, isPassableProp, attachPassPoints)

__all__ = ["resetUidCounter", "uid", "seat", "solidBox", "solidSpan", "expose", "markDynamic", "gripAnchor", "GRAVITY",
    "AIR_DENSITY", "BASIS", "SOURCES", "resolveSource", "paneTransmission", "MATERIALS", "MATERIAL_ALIASES",
    "materialKeyOf", "getMaterial", "FRICTION", "frictionBetween", "FAMILY_BANDS", "familyBand", "inBand", "densityOf",
    "boxPart", "cylinderPart", "ellipsoidPart", "solidMeshPart", "shellMeshPart", "composeBody", "inertiaAboutAxis",
    "liquidPart", "tipAngle", "loadedTip", "rearSeatLoad", "seatLoadCases", "pendulumPeriod", "compoundPendulum",
    "airDampingRatio", "SUSPENSION_DAMPING", "swingAmplitude", "swingAngle", "CLOSER_SIZES", "OPENING_FORCE_LIMITS",
    "closerFor", "handleForce", "swingDuration", "ANCHOR_KINDS", "requiredAnchors", "designRow", "VARIANT_STATUS",
    "BODY_MODES", "validateVariant", "defineVariants", "collectVariants", "queryVariants", "variantsByFamily",
    "variantsByEra", "variantsByCulture", "variantsByStyle", "eachOwnMesh", "measureBody", "bodySpec", "SOFTNESS_TABLE",
    "SOFTNESS_SOURCES", "SOFTNESS_LEVEL_NAMES", "BEND_LEVEL_NAMES", "softnessOf", "softnessLevel", "bendLevel",
    "bendingLength", "giveUnder", "complianceOf", "shareOfYield", "splitDepth", "markWidth", "ovalOf", "lipHeight",
    "depthLeft", "limitOf", "SOFT_CONTACT_SHAPES", "pressSoft", "prepareSoft", "softInfoOf", "seatSinkOf",
    "isSoftThing", "softTargetsOf", "sampleSoftRestHeight", "sampleSoftSurfaceWorldY", "createPillow",
    "createFloorCushion", "createPouf", "createBeanBag", "createFeatherBed", "tagAnchors", "anchorsOf", "eachAnchor",
    "frameErrors", "anchorPoint", "anchorAxis", "anchorPose", "resolveSurface", "placePropSafely", "stackProp",
    "STREET_SERVICE_CATALOG", "STREET_SERVICE_VARIANTS", "createStreetShelter", "createServiceTrolley",
    "createLiddedBox", "COURTYARD_CATALOG", "COURTYARD_VARIANTS", "createCourtyardArcade", "createTimberShopfront",
    "createWallFountain", "installHarbourOptics", "createSeaSurface", "createSeaField", "SEA_PRESETS", "DRINKWARE",
    "createCup", "createCarafe", "createShipWake", "createIstanbulFerry", "ISTANBUL_FERRIES", "createDoubleEndedFerry",
    "KUCUKSU", "createIETTBus", "IETT_BUSES", "planBusTrip", "createFlag", "createRoofMetal", "createKarakoyTerminal",
    "KARAKOY_TERMINAL", "KARAKOY_PLAN", "createKarakoyWaterfront", "createQuayNewsstand", "createSimitCart",
    "createShip", "SHIPS", "createFerryPier", "createHarbourBeacon", "createChannelBuoy", "createRoadTransport",
    "ROAD_TRANSPORT", "planRoadTrip", "BASE_DROP", "createStudyShell", "createLectureHallShell",
    "createGlassCorridorShell", "createVaultedArchiveShell", "createSandstoneDaisShell", "createSculpturalTree",
    "createTwilightGroveShell", "ARCHITECTURE_CATALOG", "createCobblestonePaving", "createFlagstonePath",
    "createStreetLamp", "createParkBench", "createStoneFountain", "createIronFenceSection", "createSidewalkBistroSet",
    "createStreetBollard", "createStonePlanterBox", "createShopAwning", "createVintageMailbox", "createStreetSignpost",
    "createCurbSection", "OUTDOOR_CATALOG", "KNEE_CLEARANCE_MIN", "createExecutiveDesk", "createSeminarTable",
    "createDraftingBench", "createWorkbench", "createStudyChair", "createArmchair", "createLectureStool",
    "createHoverChair", "createBookcase", "createVitrineCase", "createDrawerCabinet", "createLectern",
    "createSpecimenPedestal", "createHingedDoor", "pairChairToDesk", "FURNITURE_CATALOG", "FURNITURE_VARIANTS",
    "createBankerLamp", "createTallowCandle", "createVictorianGasLamp", "createEmberLantern", "createManuscriptFolio",
    "createFountainPen", "createTypewriter", "createCoffeeCupAndSaucer", "createBookStack", "createBookRow",
    "createClayTablet", "createPocketWatch", "PROP_CATALOG", "PROP_VARIANTS", "createBrassScales",
    "createMarbleFunnelCounter", "createRelayBoard", "createTuningFork", "genevaAngle", "createGenevaTapeMechanism",
    "createPolygraphDrum", "createRecursiveBinHopper", "createChevalOpticalMirror", "createChessTableSet",
    "createToleranceGimbal", "createCeilingOculus", "createPianoKeyFacade", "createHandCrankAutomaton",
    "INSTRUMENT_CATALOG", "INSTRUMENT_VARIANTS", "createBotanicalTree", "createPottedBotanical", "createReedCluster",
    "createWaterRippleSurface", "createLivingFlameAndEmbers", "createSunbeamDustMotes", "createLinenCurtain",
    "createTwilightFlyers", "ORGANICS_CATALOG", "getNeutralFoliageTexture", "FOLIAGE_HUE_LEVELS", "SEASON_HUE_ALIASES",
    "resolvePlantPalette", "createClimbingVine", "createWindowPlanterBox", "createHedgeRow", "createFloweringShrub",
    "createMonsteraPlanter", "createIndoorPalm", "BOTANICAL_EXTENDED_CATALOG", "createVoidConveyor",
    "createUnderfloorDrive", "createWallGearTrain", "createOverheadLineShaft", "createHoodedFeedChute",
    "createDifferentialAssembly", "createCamRockerDrive", "MECHANISMS_CATALOG", "WHITE_POINTS", "whiteToLinear",
    "REFERENCE_WHITE", "tubeSagitta", "POWER_MODELS", "evalDisplayPower", "CONTENT_MODES", "SOFT_KEYS",
    "createDisplayFace", "displayInfo", "tagScreenEmitter", "screenEmitterOf", "adaptScreenExposure",
    "createScreenLight", "createDisplay", "createProjectionScreen", "SCREENS_CATALOG", "SCREEN_SOURCES",
    "SCREEN_VARIANTS", "KEY_UNIT", "touchTypingFinger", "createKeyField", "createKeyboard", "createPortableTypewriter",
    "createLaptop", "createHandheld", "createDeskTelephone", "createMouse", "createTrackpad", "createRemoteControl",
    "DEVICES_CATALOG", "DEVICE_SOURCES", "DEVICE_VARIANTS", "createCodex", "createCoilNotebook", "createSheaf",
    "rollRadius", "createScroll", "createNewspaper", "createInscribedClay", "createWaxTablets", "createIndexCardBox",
    "WRITTEN_CATALOG", "WRITTEN_SOURCES", "WRITTEN_VARIANTS", "createWritingInstrument", "poseInstrument",
    "shaftDirection", "createInkwell", "createBoardEraser", "WRITING_PACE", "cursiveStrokes", "TRACE_LIMIT",
    "createInkTrace", "WRITING_CATALOG", "WRITING_SOURCES", "WRITING_VARIANTS", "MEDIA_VIOLATION_CODES", "MEDIA_LIMITS",
    "auditMediaInterfaces", "createUprightBass", "createParlorGuitar", "createUprightPiano", "createPianoBench",
    "createJazzDrumKit", "createDrumThrone", "createDrumstick", "createBrassHorn", "createTrumpet", "createSaxophone",
    "createBowedString", "createViolin", "createCello", "createBow", "createMusicStand", "createVintageMicStand",
    "MUSIC_INSTRUMENT_CATALOG", "createParquet", "createWovenRug", "createFramedPortrait", "createCoatStand",
    "createJukebox", "createCashRegister", "createRotaryPhone", "VENUE_CATALOG", "VENUE_VARIANTS", "createVaporPlume",
    "createDoor", "createCabinetUnit", "createDrawerUnit", "DOOR_CATALOG", "DOOR_VARIANTS", "DOOR_SOURCES",
    "createWindow", "WINDOW_CATALOG", "WINDOW_VARIANTS", "WINDOW_SOURCES", "createWallControl", "WALL_CONTROL_CATALOG",
    "WALL_CONTROL_VARIANTS", "WALL_CONTROL_SOURCES", "createDrape", "createGlassLight", "floorOf", "glazingOf",
    "transmissionMap", "BODY_SHARES", "guideOperation", "guideState", "OPERATION_CODES", "operationOf", "planOperation",
    "driveOperation", "operationSeconds", "openingsOf", "fitOpening", "masonryOverlap", "declareSweep",
    "auditOperation", "createBottleShelf", "createBottle", "createSnackDish", "createTumbler", "createAshtray",
    "createShadedTableLamp", "HOSPITALITY_VARIANTS", "createEgyptianFoldingStool", "createLionLegChair",
    "createKlismos", "createIronCurule", "createHorseshoeFoldingChair", "createSavonarola", "createGlastonbury",
    "createWindsor", "createChippendale", "createAsesedwa", "createMilkingStool", "createShakerChair",
    "createLadderRocker", "createBentwoodChair", "createTubChair", "createStrapTubeChair", "createPavilionChair",
    "createShellLounge", "createShellOttoman", "createSCantilever", "createZaisu", "createTaskChair",
    "createKnottedChair", "createLoopBarStool", "createRomanCouch", "createLuohanBed", "createCassapanca",
    "createBackedBench", "createPanelledSettle", "createCamelbackSettee", "createCanedDaybed", "createChaiseLongue",
    "createGrecianCouch", "createOttomanDivan", "createCharpai", "createIronGardenBench", "createChurchPew",
    "createTubeChaise", "createSteelDaybed", "createChesterfield", "createFoamWedge", "createKangTable",
    "createArtNouveauDesk", "createRoundTable", "createAccessibleTable", "createSeatedCounter", "createStandingDesk",
    "FLOOR_LAP_CLEARANCE", "SEATING_FINISHES", "scaleRange", "SEATING_SOURCES", "SEATING_CATALOG", "createSeating",
    "querySeating", "pairSeating", "stanceFor", "rockingMotion", "rockAngle", "withSitter", "auditSeatPlaces",
    "createSnowCover", "createVessel", "createAmphoraStand", "arrangeStems", "placeVesselSafely", "vesselStability",
    "createLiquidBody", "levelLiquid", "pourAngle", "sliceVessel", "volumeUnder", "STEM_KINDS", "VESSEL_SOURCES",
    "VESSEL_VARIANTS", "VESSEL_CATALOG", "VESSEL_KEYS", "createHangingLight", "createCandleHolder", "planHang",
    "hangFixture", "planSwing", "lightSpread", "limitNearLight", "nearLightGlsl", "applyLean", "REFERENCE_SWING",
    "HEAD_CLEARANCE", "TABLE_CLEARANCE", "CANDLE_BURN", "candleBurnRate", "LIGHTING_TIMES", "filamentStart",
    "tubeStart", "LIGHT_FIXTURE_SOURCES", "HANGING_LIGHT_VARIANTS", "HANGING_LIGHT_CATALOG", "HANGING_LIGHT_KEYS",
    "CANDLE_HOLDER_SOURCES", "CANDLE_HOLDER_VARIANTS", "CANDLE_HOLDER_CATALOG", "CANDLE_HOLDER_KEYS", "arcPoints",
    "sweepTube", "BURN_EVENTS", "BURN_MODEL", "ASH_LIMITS", "MATCH_MODEL", "LIGHTER_MODEL", "planBurn",
    "createBurnState", "evalBurn", "burnRate", "createMatchState", "evalMatch", "createLighterState", "evalLighter",
    "SMOKE_SOURCES", "SMOKE_LIMITS", "PLUME_DEFAULTS", "CLOUD_DEFAULTS", "createSmokeSample", "plumeRise", "cloudFront",
    "cloudFade", "createTipPlume", "createExhaledCloud", "SMOKE_CATALOG", "SMOKING_SOURCES", "coalLevel",
    "MATCH_LENGTH", "createCigar", "createCigarette", "createCigaretteHolder", "createPipe", "createSmokersAshtray",
    "createMatch", "createMatchbox", "createFlintLighter", "createCigarCutter", "createPipeTamper",
    "createTobaccoPouch", "createCigarBox", "createCigaretteCase", "SMOKING_VARIANTS", "SMOKING_CATALOG",
    "createSmokingArticle", "STICK_SOURCES", "DRESS_CANE_SPAN", "fitStickLength", "createStick", "createCaneStand",
    "STICK_VARIANTS", "STICK_CATALOG", "createBroom", "fitBroom", "createDustpan", "fitDustpan", "createLitter",
    "CLEANING_CATALOG", "createRomanAtriumSetting", "createMedievalScriptoriumSetting", "createGothicNaveBaySetting",
    "createRenaissanceStudioloSetting", "createOttomanMedreseSetting", "createJapaneseWashitsuSetting",
    "createEnlightenmentSalonSetting", "createLineShaftFactorySetting", "createModernistPavilionSetting",
    "createComputerLab1980sSetting", "INDOOR_SETTINGS_CATALOG", "INDOOR_SETTINGS_META", "INDOOR_SETTINGS_KEYS",
    "createIndoorSetting", "queryIndoorSettings", "auditSettingEra", "createBackgammonSet", "readDie", "DIE_FACES",
    "BACKGAMMON_BAR", "BOARD_GAME_CATALOG", "createFootball", "SPORTS_CATALOG", "createHairScissors", "createComb",
    "GROOMING_CATALOG", "FOOTWEAR_CATALOG", "FOOTWEAR_KINDS", "LAST_LENGTH", "createFootwear", "createFootwearPair",
    "footwearGeometry", "footwearMaterials", "clearSurfaceCraftCache", "getSurfaceCraftCacheSize", "WOOD_SPECIES",
    "createWoodCraftTexture", "makeWoodMaterial", "STONE_STYLES", "createStoneCraftTexture", "makeStoneMaterial",
    "TEXTILE_TYPES", "MARBLING_STYLES", "createTextileCraftTexture", "makeTextileMaterial",
    "makeLeatherBlotterMaterial", "METAL_PATINAS", "createMetalPatinaTexture", "makeMetalPatinaMaterial",
    "createEndbandTexture", "createPageEdgesTexture", "SPINE_GRAMMARS", "computeBandPositions",
    "createBookSpineTexture", "createBookCoverTexture", "ARTISAN_BOOK_SOURCES", "ARTISAN_BOOK_ARCHIVE",
    "ARTISAN_BOOK_STYLES", "ARTISAN_BOOK_VARIANTS", "ARTISAN_BOOK_CATALOG", "resolveBookEra", "stylesForYear",
    "createArtisanBook", "createVariedBookRow", "createVariedBookStack", "auditBooksEra", "ARTISAN_TABLE_SOURCES",
    "ARTISAN_TABLE_STYLES", "ARTISAN_TABLE_CATALOG", "ARTISAN_TABLE_VARIANTS", "createGothicWritingDesk",
    "createArtisanTable", "BIRD_DEFAULT_POSE", "BIRD_CATALOG", "createPerchingBird", "createRaven", "SCULPTURE_SOURCES",
    "SCULPTURE_CATALOG", "SCULPTURE_VARIANTS", "createClassicalBust", "CLOCK_SOURCES", "CLOCK_CATALOG",
    "CLOCK_VARIANTS", "createPendulumClock", "GOTHIC_STUDY_SOURCES", "GOTHIC_STUDY_CATALOG", "GOTHIC_STUDY_VARIANTS",
    "createGothicCasementWindow", "createGothicBookcase", "createGothicFireplace", "createWaxSealKit",
    "createDrippingChamberstick", "createLooseFloorboard", "createParlorOilLamp", "createGothicCandelabrum",
    "createGothicWallSconce", "BAG_CATALOG", "BAG_SOURCES", "BAG_VARIANTS", "createShoppingBag", "createSuitcase",
    "createBackpack", "createUmbrella", "createCardboardBox", "createCarryBox", "VEHICLE_CATALOG", "VEHICLE_VARIANTS",
    "createBicycle", "createHandcart", "createTramCar", "createRowboat", "createParkedCar", "createHorseCarriage",
    "createMotorScooter", "createDeliveryVan", "createCityBus", "createHarborLaunch", "createVehicle", "RAILWAY_TYPES",
    "RAILWAY_SPECS", "RAILWAY_SOURCES", "RAILWAY_VARIANTS", "RAILWAY_CATALOG", "createRailwayTrack", "sampleRailway",
    "TRAIN_SOURCES", "TRAIN_VARIANTS", "TRAIN_CATALOG", "createSteamLocomotive", "createCoalTender",
    "createElectricTrain", "createHeritageElectricLoco", "createPassengerCoach", "createFreightWagon",
    "createTrainConsist", "PASS_POINT_RULES", "passPointsOf", "isPassableProp", "attachPassPoints", "ARCH_SOURCES",
    "COLUMN_ORDERS", "INTERCOLUMNIATION", "ARCH_PROFILES", "STAIR_LIMITS", "TATAMI", "TATAMI_ROOMS", "KAMOI",
    "ARCH_RULE_CODES", "columnSize", "axialSpacing", "shaftDiminution", "archCurve", "archResidual", "stairPlan",
    "tatamiLayout", "tatamiFaults", "checkArch", "erasOverlap", "eraIntersection", "ARCH_KIT_VARIANTS", "ARCH_BODY",
    "archMaterial", "WALL_TYPES", "FLOOR_TYPES", "ROOF_TYPES", "RAIL_STYLES", "createColumn", "createColonnade",
    "createEntablature", "createPediment", "createBeam", "createArch", "createArcade", "createTruss",
    "createJoistCeiling", "createFlatSlab", "createVault", "createDome", "createMuqarnas", "createWallBay",
    "createScreenBay", "createFloorBay", "createStylobate", "createDais", "createStair", "createBalustrade",
    "createRoof", "createPortico", "createCoveredWalk", "createPergola", "createEngawa", "ARCH_KIT_CATALOG",
    "auditArchitecture", "planGrid", "resolveSetting", "auditShellEra", "composeShell", "doricStoaSpec",
    "gothicBaySpec", "tatamiRoomSpec", "createDoricStoaShell", "createGothicBayShell", "createTatamiRoomShell",
    "ARCH_SHELL_CATALOG", "MARK_KINDS", "createMarkBatch", "DEFAULT_TONES", "lampLight", "createRainfall",
    "createSnowfall", "createFallingLeaves", "createDustDrift", "createBreath", "SHEET_WAVES", "createOpenWater",
    "createShore", "createRiver", "createFountainWater", "createDrips", "createFlameBody", "createSmokePlume",
    "createEmbers", "createFire", "steepestSlope", "createDuneField", "createSnowBlanket", "createScree",
    "createRockStrata", "TERRAIN_SOURCES", "REPOSE", "WALK_LIMITS", "lerp", "clamp", "smooth", "groundMaterial",
    "waterMaterial", "createField", "fieldSolid", "layGround", "layCover", "relief", "bend", "nearest", "rock", "tuft",
    "sow", "slopeAt", "createTerrainField", "createRakedGravelBed", "createQuayWall", "createSwitchbackTrail",
    "createYurt", "createRuinedColumn", "createWaterChannel", "createSteppingStones", "auditTerrain", "TERRAIN_CATALOG",
    "CURTAIN_STYLES", "createCurtain", "createWindowInteriorBay", "createAlpineConifer", "createAccentTree",
    "createStoneBench", "createStoneLantern", "createCargoBarrel", "createCargoCrate", "GREEK_STOA_SPEC",
    "OTTOMAN_COURTYARD_SPEC", "MEDIEVAL_CLOISTER_SPEC", "ZEN_GARDEN_SPEC", "GAS_LIT_STREET_SPEC", "DESERT_RUINS_SPEC",
    "STEPPE_CAMP_SPEC", "HISTORIC_HARBOUR_SPEC", "COVERED_BAZAAR_SPEC", "ALPINE_PASS_SPEC", "createGreekStoaSetting",
    "createOttomanCourtyardSetting", "createMedievalCloisterSetting", "createZenGardenSetting",
    "createGasLitStreetSetting", "createDesertRuinsSetting", "createSteppeCampSetting", "createHistoricHarbourSetting",
    "createCoveredBazaarSetting", "createAlpinePassSetting", "OUTDOOR_SETTING_SPECS", "OUTDOOR_SETTING_KEYS",
    "OUTDOOR_SETTINGS_CATALOG", "createOutdoorSetting", "auditOutdoorSettingEra", "auditOutdoorSeekParity",
    "auditOutdoorSetting"]
