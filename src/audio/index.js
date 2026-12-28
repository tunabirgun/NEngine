/**
 * NEngine Audio: Sound and Voice Catalogs, Levels, Placement, Mix, Bridge, Audits, and Generation
 *
 * Plain data and planning. The engine contains and offers no sounds or voices: audio files, voice
 * IDs, and keys are the user's own and stay outside it, and nothing here plays sound. `mix.js` filters and measures samples that are handed to it. Everything
 * runs offline unless a client is created in 'live' mode.
 */

export { SOUND_CATALOG, SOUND_FAMILIES, SOUND_CATEGORIES, SOUND_GROUPS, SOUND_FIELDS, getSound, querySounds, pickTake, soundFileKeys } from './sound_catalog.js';
export { VOICE_CATALOG, VOICE_EFFORT, getVoice, queryVoices } from './voice_catalog.js';
export { SOUND_LEVELS, LEVEL_SOURCES, GAIN_LAW, levelClass, levelAtListener, playbackLufs, clipGain } from './levels.js';
export { LEARNED_NOTE, LEARNED_CLIP_LIMITS, SOUND_PROFILES } from './learned_profiles.js';
export { soundProfile, compareToProfile } from './profiles.js';
export { ABSORPTION, OUTDOOR_SPACES, OBSTRUCTION_DB, SPEED_OF_SOUND_AIR, absorptionOf, roomSpace, resolveSpace, equalPowerPan, distanceTone, planPlacement } from './placement.js';
export {
  TYPICAL_SOURCES, OUTDOOR_SOUNDS, makeCue, soundsForSetting, rainBed, windBed, waterBed, fireBed, thunderSound, pourSound, fillPitch,
  cuesFromWeather, cuesFromWalk, cuesFromLandings, cuesFromStick, cuesFromTyping, cuesFromBurn, filesNeeded,
} from './bridge.js';
export {
  MIX_VIOLATION_CODES, SOUNDTRACK_LIMITS, ECHO_DIP, OPENINGS, ROOM_ECHOES, STEP_BACK, toneFilters, filterSamples, applyTone, echoFilters, firstEchoes,
  planThroughOpening, stepBackDb, integratedLoudness, voicesOverStreet, limiterReserve, measureJoin, auditSoundtrack,
} from './mix.js';
export { GENERAL_CLIP_LIMITS, CLIP_LIMITS, MIX_LIMITS, auditClip, auditMix } from './audit.js';
export { AUDIO_API, AUDIO_CLIENT_MODES, LANGUAGE_CODE_RE, audioCacheKey, estimateCredits, readKey, createAudioClient } from './elevenlabs_client.js';
export { sampleCameraAudio, mixCameraAudio } from './camera.js';
