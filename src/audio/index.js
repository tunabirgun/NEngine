/**
 * NEngine Audio: Sound and Voice Catalogs, Levels, Placement, Bridge, Audits, and Generation
 *
 * Plain data and planning. The engine contains and offers no sounds or voices: audio files, voice
 * IDs, and keys are the user's own and stay outside it, and nothing here plays or mixes sound. Everything runs offline unless a client is created in 'live' mode.
 */

export { SOUND_CATALOG, SOUND_FAMILIES, SOUND_CATEGORIES, SOUND_GROUPS, SOUND_FIELDS, getSound, querySounds, pickTake, soundFileKeys } from './sound_catalog.js';
export { VOICE_CATALOG, VOICE_EFFORT, getVoice, queryVoices } from './voice_catalog.js';
export { SOUND_LEVELS, LEVEL_SOURCES, GAIN_LAW, levelClass, levelAtListener, playbackLufs, clipGain } from './levels.js';
export { LEARNED_NOTE, LEARNED_CLIP_LIMITS, SOUND_PROFILES } from './learned_profiles.js';
export { soundProfile, compareToProfile } from './profiles.js';
export { ABSORPTION, OUTDOOR_SPACES, OBSTRUCTION_DB, SPEED_OF_SOUND_AIR, absorptionOf, roomSpace, resolveSpace, equalPowerPan, planPlacement } from './placement.js';
export {
  TYPICAL_SOURCES, OUTDOOR_SOUNDS, makeCue, soundsForSetting, rainBed, windBed, waterBed, fireBed, thunderSound, pourSound, fillPitch,
  cuesFromWeather, cuesFromWalk, cuesFromStick, cuesFromTyping, cuesFromBurn, filesNeeded,
} from './bridge.js';
export { GENERAL_CLIP_LIMITS, CLIP_LIMITS, MIX_LIMITS, auditClip, auditMix } from './audit.js';
export { AUDIO_API, AUDIO_CLIENT_MODES, LANGUAGE_CODE_RE, audioCacheKey, estimateCredits, readKey, createAudioClient } from './elevenlabs_client.js';
