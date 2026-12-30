/**
 * NEngine Procedural Library Barrel
 *
 * Exports architectural shells, sculptural trees, 14 ergonomic auto-tagged furniture
 * items, 25+ tactile props and precision instruments, and safe surface placement.
 */

export {
  resetUidCounter,
  uid,
  seat,
  solidBox,
  solidSpan,
  expose,
  markDynamic,
  gripAnchor,
} from './common.js';

export {
  GRAVITY,
  AIR_DENSITY,
  BASIS,
  SOURCES,
  resolveSource,
  paneTransmission,
  MATERIALS,
  MATERIAL_ALIASES,
  materialKeyOf,
  getMaterial,
  FRICTION,
  frictionBetween,
  FAMILY_BANDS,
  familyBand,
  inBand,
  densityOf,
  boxPart,
  cylinderPart,
  ellipsoidPart,
  solidMeshPart,
  shellMeshPart,
  composeBody,
  inertiaAboutAxis,
  liquidPart,
  tipAngle,
  loadedTip,
  rearSeatLoad,
  seatLoadCases,
  pendulumPeriod,
  compoundPendulum,
  airDampingRatio,
  SUSPENSION_DAMPING,
  swingAmplitude,
  swingAngle,
  CLOSER_SIZES,
  OPENING_FORCE_LIMITS,
  closerFor,
  handleForce,
  swingDuration,
  ANCHOR_KINDS,
  requiredAnchors,
  designRow,
  VARIANT_STATUS,
  BODY_MODES,
  validateVariant,
  defineVariants,
  collectVariants,
  queryVariants,
  variantsByFamily,
  variantsByEra,
  variantsByCulture,
  variantsByStyle,
} from './physical.js';

export { eachOwnMesh, measureBody, bodySpec } from './bodies.js';

export {
  SOFTNESS_TABLE,
  SOFTNESS_SOURCES,
  SOFTNESS_LEVEL_NAMES,
  BEND_LEVEL_NAMES,
  softnessOf,
  softnessLevel,
  bendLevel,
  bendingLength,
  giveUnder,
  complianceOf,
  shareOfYield,
  splitDepth,
  markWidth,
  ovalOf,
  lipHeight,
  depthLeft,
  limitOf,
} from './softness.js';

export {
  SOFT_CONTACT_SHAPES,
  pressSoft,
  prepareSoft,
  softInfoOf,
  seatSinkOf,
  isSoftThing,
  softTargetsOf,
  sampleSoftRestHeight,
  sampleSoftSurfaceWorldY,
  createPillow,
  createFloorCushion,
  createPouf,
  createBeanBag,
  createFeatherBed,
} from './soft_press.js';

export {
  tagAnchors,
  anchorsOf,
  eachAnchor,
  frameErrors,
  anchorPoint,
  anchorAxis,
  anchorPose,
} from './anchors.js';

export {
  resolveSurface,
  placePropSafely,
  stackProp,
} from './placement.js';

export {
  STREET_SERVICE_CATALOG, STREET_SERVICE_VARIANTS, createStreetShelter, createServiceTrolley, createLiddedBox,
} from './street_service.js';

export {
  COURTYARD_CATALOG, COURTYARD_VARIANTS, createCourtyardArcade, createTimberShopfront, createWallFountain,
} from './courtyard.js';
export { installHarbourOptics } from './harbour_optics.js';
export { createSeaSurface, createSeaField, SEA_PRESETS } from './sea_surface.js';
export { DRINKWARE, createCup, createCarafe } from './drinkware.js';
export { createShipWake } from './ship_wake.js';
export { createIstanbulFerry, ISTANBUL_FERRIES } from './istanbul_ferries.js';
export { createDoubleEndedFerry, KUCUKSU } from './double_ended_ferry.js';
export { createIETTBus, IETT_BUSES, planBusTrip } from './iett.js';
export { createFlag } from './flags.js';
export { createRoofMetal } from './roof_metal.js';
export { createKarakoyTerminal, KARAKOY_TERMINAL, KARAKOY_PLAN } from './karakoy_terminal.js';
export { createKarakoyWaterfront } from './karakoy.js';
export { createQuayNewsstand, createSimitCart } from './karakoy_stalls.js';
export { createShip, SHIPS } from './ships.js';
export { createFerryPier, createHarbourBeacon, createChannelBuoy } from './ferry_pier.js';
export { createRoadTransport, ROAD_TRANSPORT, planRoadTrip } from './road_transport.js';

export {
  BASE_DROP,
  createStudyShell,
  createLectureHallShell,
  createGlassCorridorShell,
  createVaultedArchiveShell,
  createSandstoneDaisShell,
  createSculpturalTree,
  createTwilightGroveShell,
  ARCHITECTURE_CATALOG,
} from './architecture.js';

export {
  createCobblestonePaving,
  createFlagstonePath,
  createStreetLamp,
  createParkBench,
  createStoneFountain,
  createIronFenceSection,
  createSidewalkBistroSet,
  createStreetBollard,
  createStonePlanterBox,
  createShopAwning,
  createVintageMailbox,
  createStreetSignpost,
  createCurbSection,
  OUTDOOR_CATALOG,
} from './outdoor.js';

export {
  KNEE_CLEARANCE_MIN,
  createExecutiveDesk,
  createSeminarTable,
  createDraftingBench,
  createWorkbench,
  createStudyChair,
  createArmchair,
  createLectureStool,
  createHoverChair,
  createBookcase,
  createVitrineCase,
  createDrawerCabinet,
  createLectern,
  createSpecimenPedestal,
  createHingedDoor,
  pairChairToDesk,
  FURNITURE_CATALOG,
  FURNITURE_VARIANTS,
} from './furniture.js';

export {
  createBankerLamp,
  createTallowCandle,
  createVictorianGasLamp,
  createEmberLantern,
  createManuscriptFolio,
  createFountainPen,
  createTypewriter,
  createCoffeeCupAndSaucer,
  createBookStack,
  createBookRow,
  createClayTablet,
  createPocketWatch,
  PROP_CATALOG,
  PROP_VARIANTS,
} from './props.js';

export {
  createBrassScales,
  createMarbleFunnelCounter,
  createRelayBoard,
  createTuningFork,
  genevaAngle,
  createGenevaTapeMechanism,
  createPolygraphDrum,
  createRecursiveBinHopper,
  createChevalOpticalMirror,
  createChessTableSet,
  createToleranceGimbal,
  createCeilingOculus,
  createPianoKeyFacade,
  createHandCrankAutomaton,
  INSTRUMENT_CATALOG,
  INSTRUMENT_VARIANTS,
} from './instruments.js';

export {
  createBotanicalTree,
  createPottedBotanical,
  createReedCluster,
  createWaterRippleSurface,
  createLivingFlameAndEmbers,
  createSunbeamDustMotes,
  createLinenCurtain,
  createTwilightFlyers,
  ORGANICS_CATALOG,
} from './organics.js';

export {
  getNeutralFoliageTexture,
  FOLIAGE_HUE_LEVELS,
  SEASON_HUE_ALIASES,
  resolvePlantPalette,
  createClimbingVine,
  createWindowPlanterBox,
  createHedgeRow,
  createFloweringShrub,
  createMonsteraPlanter,
  createIndoorPalm,
  BOTANICAL_EXTENDED_CATALOG,
} from './botanical_extended.js';

export {
  createVoidConveyor,
  createUnderfloorDrive,
  createWallGearTrain,
  createOverheadLineShaft,
  createHoodedFeedChute,
  createDifferentialAssembly,
  createCamRockerDrive,
  MECHANISMS_CATALOG,
} from './mechanisms.js';

export {
  WHITE_POINTS,
  whiteToLinear,
  REFERENCE_WHITE,
  tubeSagitta,
  POWER_MODELS,
  evalDisplayPower,
  CONTENT_MODES,
  SOFT_KEYS,
  createDisplayFace,
  displayInfo,
  tagScreenEmitter,
  screenEmitterOf,
  adaptScreenExposure,
  createScreenLight,
  createDisplay,
  createProjectionScreen,
  SCREENS_CATALOG,
  SCREEN_SOURCES,
  SCREEN_VARIANTS,
} from './screens.js';

export {
  KEY_UNIT,
  touchTypingFinger,
  createKeyField,
  createKeyboard,
  createPortableTypewriter,
  createLaptop,
  createHandheld,
  createDeskTelephone,
  createMouse,
  createTrackpad,
  createRemoteControl,
  DEVICES_CATALOG,
  DEVICE_SOURCES,
  DEVICE_VARIANTS,
} from './devices.js';

export {
  createCodex,
  createCoilNotebook,
  createSheaf,
  rollRadius,
  createScroll,
  createNewspaper,
  createInscribedClay,
  createWaxTablets,
  createIndexCardBox,
  WRITTEN_CATALOG,
  WRITTEN_SOURCES,
  WRITTEN_VARIANTS,
} from './written_media.js';

export {
  createWritingInstrument,
  poseInstrument,
  shaftDirection,
  createInkwell,
  createBoardEraser,
  WRITING_PACE,
  cursiveStrokes,
  TRACE_LIMIT,
  createInkTrace,
  WRITING_CATALOG,
  WRITING_SOURCES,
  WRITING_VARIANTS,
} from './writing_instruments.js';

export { MEDIA_VIOLATION_CODES, MEDIA_LIMITS, auditMediaInterfaces } from '../validation/media_interfaces.js';

export { createUprightBass, createParlorGuitar } from './strings.js';

export {
  createUprightPiano,
  createPianoBench,
  createJazzDrumKit,
  createDrumThrone,
  createDrumstick,
  createBrassHorn,
  createTrumpet,
  createSaxophone,
  createBowedString,
  createViolin,
  createCello,
  createBow,
  createMusicStand,
  createVintageMicStand,
  MUSIC_INSTRUMENT_CATALOG,
} from './music_instruments.js';

export {
  createParquet,
  createWovenRug,
  createFramedPortrait,
  createCoatStand,
  createJukebox,
  createCashRegister,
  createRotaryPhone,
  VENUE_CATALOG,
  VENUE_VARIANTS,
} from './venue.js';

export { createVaporPlume } from './vapor.js';

export {
  createDoor,
  createCabinetUnit,
  createDrawerUnit,
  DOOR_CATALOG,
  DOOR_VARIANTS,
  DOOR_SOURCES,
} from './doors.js';

export { createWindow, WINDOW_CATALOG, WINDOW_VARIANTS, WINDOW_SOURCES } from './windows.js';

export {
  createWallControl,
  WALL_CONTROL_CATALOG,
  WALL_CONTROL_VARIANTS,
  WALL_CONTROL_SOURCES,
} from './wall_controls.js';

export { createDrape } from './drapery.js';

export { createGlassLight, floorOf, glazingOf, transmissionMap } from './glass_light.js';

export { BODY_SHARES, guideOperation, guideState } from './operation_guide.js';

export {
  OPERATION_CODES,
  operationOf,
  planOperation,
  driveOperation,
  operationSeconds,
  openingsOf,
  fitOpening,
  masonryOverlap,
  declareSweep,
  auditOperation,
} from './openings.js';

export {
  createBottleShelf,
  createBottle,
  createSnackDish,
  createTumbler,
  createAshtray,
  createShadedTableLamp,
  HOSPITALITY_VARIANTS,
} from './hospitality.js';

export {
  createEgyptianFoldingStool,
  createLionLegChair,
  createKlismos,
  createIronCurule,
  createHorseshoeFoldingChair,
  createSavonarola,
  createGlastonbury,
  createWindsor,
  createChippendale,
  createAsesedwa,
  createMilkingStool,
  createShakerChair,
  createLadderRocker,
  createBentwoodChair,
  createTubChair,
  createStrapTubeChair,
  createPavilionChair,
  createShellLounge,
  createShellOttoman,
  createSCantilever,
  createZaisu,
  createTaskChair,
  createKnottedChair,
  createLoopBarStool,
  createRomanCouch,
  createLuohanBed,
  createCassapanca,
  createBackedBench,
  createPanelledSettle,
  createCamelbackSettee,
  createCanedDaybed,
  createChaiseLongue,
  createGrecianCouch,
  createOttomanDivan,
  createCharpai,
  createIronGardenBench,
  createChurchPew,
  createTubeChaise,
  createSteelDaybed,
  createChesterfield,
  createFoamWedge,
  createKangTable,
  createArtNouveauDesk,
  createRoundTable,
  createAccessibleTable,
  createSeatedCounter,
  createStandingDesk,
  FLOOR_LAP_CLEARANCE,
  SEATING_FINISHES,
  scaleRange,
  SEATING_SOURCES,
  SEATING_CATALOG,
  createSeating,
  querySeating,
  pairSeating,
  stanceFor,
  rockingMotion,
  rockAngle,
  withSitter,
  auditSeatPlaces,
} from './seating.js';
export * from './arch_kit.js';
export * from './arch_compose.js';

export * from './element_marks.js';
export * from './weather_elements.js';
export * from './water_elements.js';
export * from './fire_elements.js';
export * from './ground_elements.js';
export { createSnowCover } from './snow_cover.js';
export * from './terrain.js';
export * from './settings_outdoor.js';

export {
  createVessel,
  createAmphoraStand,
  arrangeStems,
  placeVesselSafely,
  vesselStability,
  createLiquidBody,
  levelLiquid,
  pourAngle,
  sliceVessel,
  volumeUnder,
  STEM_KINDS,
  VESSEL_SOURCES,
  VESSEL_VARIANTS,
  VESSEL_CATALOG,
  VESSEL_KEYS,
} from './vessels.js';

export {
  createHangingLight,
  createCandleHolder,
  planHang,
  hangFixture,
  planSwing,
  lightSpread,
  limitNearLight,
  nearLightGlsl,
  applyLean,
  REFERENCE_SWING,
  HEAD_CLEARANCE,
  TABLE_CLEARANCE,
  CANDLE_BURN,
  candleBurnRate,
  LIGHTING_TIMES,
  filamentStart,
  tubeStart,
  LIGHT_FIXTURE_SOURCES,
  HANGING_LIGHT_VARIANTS,
  HANGING_LIGHT_CATALOG,
  HANGING_LIGHT_KEYS,
  CANDLE_HOLDER_SOURCES,
  CANDLE_HOLDER_VARIANTS,
  CANDLE_HOLDER_CATALOG,
  CANDLE_HOLDER_KEYS,
} from './hanging_lights.js';

export { arcPoints, sweepTube } from './sweep.js';

export {
  BURN_EVENTS,
  BURN_MODEL,
  ASH_LIMITS,
  MATCH_MODEL,
  LIGHTER_MODEL,
  planBurn,
  createBurnState,
  evalBurn,
  burnRate,
  createMatchState,
  evalMatch,
  createLighterState,
  evalLighter,
} from './burning.js';

export {
  SMOKE_SOURCES,
  SMOKE_LIMITS,
  PLUME_DEFAULTS,
  CLOUD_DEFAULTS,
  createSmokeSample,
  plumeRise,
  cloudFront,
  cloudFade,
  createTipPlume,
  createExhaledCloud,
  SMOKE_CATALOG,
} from './smoke.js';

export {
  SMOKING_SOURCES,
  coalLevel,
  MATCH_LENGTH,
  createCigar,
  createCigarette,
  createCigaretteHolder,
  createPipe,
  createSmokersAshtray,
  createMatch,
  createMatchbox,
  createFlintLighter,
  createCigarCutter,
  createPipeTamper,
  createTobaccoPouch,
  createCigarBox,
  createCigaretteCase,
  SMOKING_VARIANTS,
  SMOKING_CATALOG,
  createSmokingArticle,
} from './smoking.js';

export {
  STICK_SOURCES,
  DRESS_CANE_SPAN,
  fitStickLength,
  createStick,
  createCaneStand,
  STICK_VARIANTS,
  STICK_CATALOG,
} from './sticks.js';

export { createBroom, fitBroom, createDustpan, fitDustpan, createLitter, CLEANING_CATALOG } from './cleaning.js';

export {
  createRomanAtriumSetting,
  createMedievalScriptoriumSetting,
  createGothicNaveBaySetting,
  createRenaissanceStudioloSetting,
  createOttomanMedreseSetting,
  createJapaneseWashitsuSetting,
  createEnlightenmentSalonSetting,
  createLineShaftFactorySetting,
  createModernistPavilionSetting,
  createComputerLab1980sSetting,
  INDOOR_SETTINGS_CATALOG,
  INDOOR_SETTINGS_META,
  INDOOR_SETTINGS_KEYS,
  createIndoorSetting,
  queryIndoorSettings,
  auditSettingEra,
} from './settings_indoor.js';

export { createBackgammonSet, readDie, DIE_FACES, BACKGAMMON_BAR, BOARD_GAME_CATALOG } from './board_games.js';
export { createFootball, SPORTS_CATALOG } from './sports.js';
export { createHairScissors, createComb, GROOMING_CATALOG } from './grooming.js';

export { FOOTWEAR_CATALOG, FOOTWEAR_KINDS, LAST_LENGTH, createFootwear, createFootwearPair, footwearGeometry, footwearMaterials } from './footwear.js';

export {
  clearSurfaceCraftCache,
  getSurfaceCraftCacheSize,
  WOOD_SPECIES,
  createWoodCraftTexture,
  makeWoodMaterial,
  STONE_STYLES,
  createStoneCraftTexture,
  makeStoneMaterial,
  TEXTILE_TYPES,
  MARBLING_STYLES,
  createTextileCraftTexture,
  makeTextileMaterial,
  makeLeatherBlotterMaterial,
  METAL_PATINAS,
  createMetalPatinaTexture,
  makeMetalPatinaMaterial,
  createEndbandTexture,
  createPageEdgesTexture,
  SPINE_GRAMMARS,
  computeBandPositions,
  createBookSpineTexture,
  createBookCoverTexture,
} from './surface_craft.js';

export {
  ARTISAN_BOOK_SOURCES,
  ARTISAN_BOOK_ARCHIVE,
  ARTISAN_BOOK_STYLES,
  ARTISAN_BOOK_VARIANTS,
  ARTISAN_BOOK_CATALOG,
  resolveBookEra,
  stylesForYear,
  createArtisanBook,
  createVariedBookRow,
  createVariedBookStack,
  auditBooksEra,
} from './artisan_books.js';

export {
  ARTISAN_TABLE_SOURCES,
  ARTISAN_TABLE_STYLES,
  ARTISAN_TABLE_CATALOG,
  ARTISAN_TABLE_VARIANTS,
  createGothicWritingDesk,
  createArtisanTable,
} from './artisan_tables.js';

export {
  BIRD_DEFAULT_POSE,
  BIRD_CATALOG,
  createPerchingBird,
  createRaven,
} from './birds.js';

export {
  SCULPTURE_SOURCES,
  SCULPTURE_CATALOG,
  SCULPTURE_VARIANTS,
  createClassicalBust,
} from './sculptures.js';

export {
  CLOCK_SOURCES,
  CLOCK_CATALOG,
  CLOCK_VARIANTS,
  createPendulumClock,
} from './clocks.js';

export {
  GOTHIC_STUDY_SOURCES,
  GOTHIC_STUDY_CATALOG,
  GOTHIC_STUDY_VARIANTS,
  createGothicCasementWindow,
  createGothicBookcase,
  createGothicFireplace,
  createWaxSealKit,
  createDrippingChamberstick,
  createLooseFloorboard,
  createParlorOilLamp,
  createGothicCandelabrum,
  createGothicWallSconce,
} from './gothic_study.js';

export {
  BAG_CATALOG,
  BAG_SOURCES,
  BAG_VARIANTS,
  createShoppingBag,
  createSuitcase,
  createBackpack,
  createUmbrella,
  createCardboardBox,
  createCarryBox,
} from './bags.js';

export {
  VEHICLE_CATALOG,
  VEHICLE_VARIANTS,
  createBicycle,
  createHandcart,
  createTramCar,
  createRowboat,
  createParkedCar,
  createHorseCarriage,
  createMotorScooter,
  createDeliveryVan,
  createCityBus,
  createHarborLaunch,
  createVehicle,
} from './vehicles.js';

export {
  RAILWAY_TYPES,
  RAILWAY_SPECS,
  RAILWAY_SOURCES,
  RAILWAY_VARIANTS,
  RAILWAY_CATALOG,
  createRailwayTrack,
  sampleRailway,
} from './railways.js';

export {
  TRAIN_SOURCES,
  TRAIN_VARIANTS,
  TRAIN_CATALOG,
  createSteamLocomotive,
  createCoalTender,
  createElectricTrain,
  createHeritageElectricLoco,
  createPassengerCoach,
  createFreightWagon,
  createTrainConsist,
} from './trains.js';

export {
  PASS_POINT_RULES,
  passPointsOf,
  isPassableProp,
  attachPassPoints,
} from './pass_points.js';
