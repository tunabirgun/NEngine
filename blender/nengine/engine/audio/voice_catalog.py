# SPDX-License-Identifier: MIT
# Translated from src/audio/voice_catalog.js. Do not edit.
import math
from ..js import Obj, RangeError, at, freeze_data, from_entries, has_own, includes, join, keys, omit, text, undefined

def voice(key, languageCode, region, age, gender, manner, accent, description, spelling=None):
    """NEngine Voice Catalog: Neutral Voice Descriptions and Speaking Guidance

    Entries describe a kind of speaker by region, age, and manner. They hold no voice IDs: users map
    keys to IDs from their own account in the client's `voices` option. The descriptions can be
    passed to `designVoice`. They name no real person.

    `accent` says whether a listener could hear the region in recordings made from the description:
      'heard'      the region was audible
      'approved'   accepted for use, not yet judged by an independent listener
      'not_heard'  the voice spoke standard language; only the words were regional, and in several
                   cases the voice also sounded decades too young. Do not rely on it as regional
      'unsure'     the listener could not tell

    What listening showed:
      - naming a region in a description was not enough: of six voices from outside Istanbul made
        that way, five spoke standard Turkish and one was unclear
      - the two that carry their region name one place, its sounds and its melody, and their texts
        are spelled the way people there speak; one or two marked words per line are enough
      - bracketed emotion tags for laughter and sighs sounded forced; plain text worked better
      - every voice comes out dry and close, so it needs a place from `planPlacement`
    """
    return freeze_data(Obj(key=key, languageCode=languageCode, region=region, age=age, gender=gender, manner=manner,
        accent=accent, description=description, spelling=spelling))

LIST = [voice("tr_thrace_man_50s", "tr", "thrace", 55, "man", "bright", "approved",
    "A Turkish man of about fifty-five who grows vegetables in a village near Babaeski, Kırklareli, in Thrace. Local Rumelian village speech: initial h is not pronounced, r at the end of a syllable melts into a long vowel, stress falls early and the sentence rises like singing and drops quickly at the end. Bright, slightly nasal, quick and friendly. He talks over a garden fence to a neighbour, at ease, never like a presenter.",
    "Drop h at the start of words (ava, ani, adi). Write bi for bir."), voice("tr_southeast_man_60s", "tr", "southeast",
    62, "man", "calm", "approved",
    "A Turkish man in his early sixties from the old town of Şanlıurfa. Urfa city accent: k at the end of words becomes a rasped h from the back of the mouth, vowels are dark and open, final vowels turn to a short i, words are pushed from the throat, and sentences move in slow waves with weight on the last words. Deep, warm, hospitable, unhurried. He talks to a neighbour on a flat roof in the evening, not performing.",
    "Write h for final and back k (çoh, yoh, bah). Final ı, u, ü become i (yüzin, kaldi)."),
    voice("tr_black_sea_man_70s", "tr", "black_sea", 77, "man", "teasing", "not_heard",
    "A Turkish man in his late seventies from the eastern Black Sea coast of Türkiye, a retired fisherman. Strong Black Sea accent, hoarse weathered voice, quick rising intonation, teasing and warm. Casual talk at a table in a small room, not an announcer.",
    "Particle da at the end of a clause (gelin da)."), voice("tr_aegean_man_80s", "tr", "aegean", 85, "man", "gentle",
    "unsure",
    "A very old Turkish man, about eighty-five, from the Aegean countryside of Türkiye. Rural Aegean accent, breathy, thin and shaky voice with pauses, gentle and absent-minded, sitting in the shade of a tree.",
    "gari once at most."), voice("tr_central_man_70s", "tr", "central_anatolia", 74, "man", "dry", "not_heard",
    "A Turkish man in his seventies from the Central Anatolian plateau, a village elder near Sivas. Thick rural Central Anatolian accent, dry low gravelly voice, few words, dry humour, slow pace, sitting by a stove."),
    voice("tr_istanbul_woman_80s", "tr", "istanbul", 84, "woman", "courteous", "heard",
    "A Turkish woman in her eighties from an old Istanbul family. Careful old-fashioned Istanbul Turkish, thin fragile voice with a slight tremor, courteous and a little ironic, speaking slowly in a quiet apartment."),
    voice("tr_aegean_woman_70s", "tr", "aegean", 73, "woman", "cheerful", "not_heard",
    "A Turkish woman in her seventies from a village in the Aegean region of Türkiye. Soft rural Aegean accent with stretched vowels, slightly cracked voice, cheerful, unhurried, talking to a neighbour while doing kitchen work. Natural room recording."),
    voice("tr_east_woman_60s", "tr", "eastern_anatolia", 65, "woman", "brisk", "not_heard",
    "A Turkish woman in her sixties from Erzurum in eastern Türkiye. Strong eastern Anatolian accent, firm full voice, brisk and motherly, speaking in a kitchen with a stove burning."),
    voice("tr_cukurova_woman_40s", "tr", "mediterranean", 45, "woman", "funny", "not_heard",
    "A Turkish woman in her forties from Adana in southern Türkiye. Southern accent, quick, loud and funny, husky voice, exaggerates, talking to a friend at a hot street corner."),
    voice("tr_istanbul_woman_20s", "tr", "istanbul", 23, "woman", "casual", "heard",
    "A tomboyish young Turkish woman in her early twenties from Istanbul, everyday modern city speech, slightly nasal, fast and casual, half laughing, talking on a phone while walking in a street."),
    voice("en_north_england_man_70s", "en", "north_england", 73, "man", "dry", "heard",
    "An Englishman in his seventies from rural Yorkshire, dry and kind, rough low voice, talking while he mends a wall outdoors."),
    voice("en_london_man_teen", "en", "london", 19, "man", "excited", "heard",
    "A young adult man of about nineteen from London with a light, bright voice, excited, slightly out of breath, talking outdoors to friends."),
    voice("es_andalusia_woman_60s", "es", "andalusia", 64, "woman", "warm", "heard",
    "A Spanish woman in her sixties from Andalusia, warm, fast southern accent, talking to a neighbour from a balcony."),
    voice("el_island_man_60s", "el", "aegean_islands", 65, "man", "relaxed", "unsure",
    "A Greek man in his sixties from an Aegean island, a sailor, gravelly relaxed voice, speaking slowly at a harbour cafe."),
    voice("ja_kyoto_woman_70s", "ja", "kansai", 72, "woman", "polite", "unsure",
    "A Japanese woman in her seventies from Kyoto, soft and polite, gentle Kansai intonation, quiet room."),
    voice("ar_levant_man_50s", "ar", "levant", 54, "man", "welcoming", "heard",
    "A man in his fifties from Damascus speaking Levantine Arabic, welcoming shopkeeper, warm mid-low voice, relaxed.")]

VOICE_CATALOG = freeze_data(from_entries([[v.key, v] for v in LIST]))

# Ways of speaking, each tied to a level class, so a call across a street is planned as loud.
VOICE_EFFORT = freeze_data(Obj(soft="voice_soft", casual="voice_casual", normal="voice_normal", raised="voice_raised",
    loud="voice_loud", call="voice_seller_call", shout="voice_shout"))

def getVoice(key):
    if not has_own(VOICE_CATALOG, key):
        raise RangeError(f"getVoice: unknown voice \"{text(key)}\" (expected {join(keys(VOICE_CATALOG), ", ")})")
    return VOICE_CATALOG[key]

FIELDS = freeze_data(["languageCode", "region", "gender", "manner", "accent", "minAge", "maxAge"])

def queryVoices(filter=undefined):
    """Voices that match every given field: `languageCode`, `region`, `gender`, `manner`, `accent`, `minAge`, `maxAge`."""
    if filter is undefined:
        filter = Obj()
    for k in keys(filter):
        if not includes(FIELDS, k):
            raise RangeError(f"queryVoices: unknown field \"{text(k)}\" (expected {join(FIELDS, ", ")})")
    minAge = filter.minAge
    if minAge is undefined:
        minAge = -math.inf
    maxAge = filter.maxAge
    if maxAge is undefined:
        maxAge = math.inf
    exact = omit(filter, "minAge", "maxAge")
    return [v for v in LIST if v.age >= minAge and v.age <= maxAge and all(at(v, k) == at(exact,
        k) for k in keys(exact))]

