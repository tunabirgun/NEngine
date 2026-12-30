# SPDX-License-Identifier: MIT
# Translated from src/audio/index.js. Do not edit.
"""NEngine Audio: Sound and Voice Catalogs, Levels, Placement, Mix, Bridge, Audits, and Generation

Plain data and planning. The engine contains and offers no sounds or voices: audio files, voice
IDs, and keys are the user's own and stay outside it, and nothing here plays sound. `mix.js` filters and measures samples that are handed to it. Everything
runs offline unless a client is created in 'live' mode.
"""
from .sound_catalog import (SOUND_CATALOG, SOUND_FAMILIES, SOUND_CATEGORIES, SOUND_GROUPS, SOUND_FIELDS, getSound,
    querySounds, pickTake, soundFileKeys)
from .voice_catalog import (VOICE_CATALOG, VOICE_EFFORT, getVoice, queryVoices)
from .levels import (SOUND_LEVELS, LEVEL_SOURCES, GAIN_LAW, levelClass, levelAtListener, playbackLufs, clipGain)
from .learned_profiles import (LEARNED_NOTE, LEARNED_CLIP_LIMITS, SOUND_PROFILES)
from .profiles import (soundProfile, compareToProfile)
from .placement import (ABSORPTION, OUTDOOR_SPACES, OBSTRUCTION_DB, SPEED_OF_SOUND_AIR, absorptionOf, roomSpace,
    resolveSpace, equalPowerPan, distanceTone, planPlacement)
from .bridge import (TYPICAL_SOURCES, OUTDOOR_SOUNDS, makeCue, soundsForSetting, rainBed, windBed, waterBed, fireBed,
    thunderSound, pourSound, fillPitch, cuesFromWeather, cuesFromWalk, cuesFromLandings, cuesFromStick, cuesFromTyping,
    cuesFromBurn, filesNeeded)
from .mix import (MIX_VIOLATION_CODES, SOUNDTRACK_LIMITS, ECHO_DIP, OPENINGS, ROOM_ECHOES, STEP_BACK, toneFilters,
    filterSamples, applyTone, echoFilters, firstEchoes, planThroughOpening, stepBackDb, integratedLoudness,
    voicesOverStreet, limiterReserve, measureJoin, auditSoundtrack)
from .audit import (GENERAL_CLIP_LIMITS, CLIP_LIMITS, MIX_LIMITS, auditClip, auditMix)
from .elevenlabs_client import (LANGUAGE_CODE_RE)
from .camera import (sampleCameraAudio, mixCameraAudio)

__all__ = ["SOUND_CATALOG", "SOUND_FAMILIES", "SOUND_CATEGORIES", "SOUND_GROUPS", "SOUND_FIELDS", "getSound",
    "querySounds", "pickTake", "soundFileKeys", "VOICE_CATALOG", "VOICE_EFFORT", "getVoice", "queryVoices",
    "SOUND_LEVELS", "LEVEL_SOURCES", "GAIN_LAW", "levelClass", "levelAtListener", "playbackLufs", "clipGain",
    "LEARNED_NOTE", "LEARNED_CLIP_LIMITS", "SOUND_PROFILES", "soundProfile", "compareToProfile", "ABSORPTION",
    "OUTDOOR_SPACES", "OBSTRUCTION_DB", "SPEED_OF_SOUND_AIR", "absorptionOf", "roomSpace", "resolveSpace",
    "equalPowerPan", "distanceTone", "planPlacement", "TYPICAL_SOURCES", "OUTDOOR_SOUNDS", "makeCue",
    "soundsForSetting", "rainBed", "windBed", "waterBed", "fireBed", "thunderSound", "pourSound", "fillPitch",
    "cuesFromWeather", "cuesFromWalk", "cuesFromLandings", "cuesFromStick", "cuesFromTyping", "cuesFromBurn",
    "filesNeeded", "MIX_VIOLATION_CODES", "SOUNDTRACK_LIMITS", "ECHO_DIP", "OPENINGS", "ROOM_ECHOES", "STEP_BACK",
    "toneFilters", "filterSamples", "applyTone", "echoFilters", "firstEchoes", "planThroughOpening", "stepBackDb",
    "integratedLoudness", "voicesOverStreet", "limiterReserve", "measureJoin", "auditSoundtrack", "GENERAL_CLIP_LIMITS",
    "CLIP_LIMITS", "MIX_LIMITS", "auditClip", "auditMix", "LANGUAGE_CODE_RE", "sampleCameraAudio", "mixCameraAudio"]
