# SPDX-License-Identifier: MIT
# Translated from src/audio/profiles.js. Do not edit.
"""NEngine Sound Profiles: Comparing a Clip With Its Family

Reads the numbers in `learned_profiles.js`, which describe generated audio and not field
recordings. A clip outside its family's range is unusual, not necessarily bad.
"""
from ..js import Obj, RangeError, at, default, entries, get, has_own, is_finite, text, truthy, undefined
from .learned_profiles import LEARNED_NOTE, SOUND_PROFILES

def soundProfile(id):
    """Profile of a family, or of its category as `category:<name>`."""
    if not has_own(SOUND_PROFILES, id):
        raise RangeError(f"soundProfile: no profile for \"{text(id)}\"")
    return SOUND_PROFILES[id]

def compareToProfile(measured, id, opts=undefined):
    """Fields where a measured clip lies outside its family's range, widened on each side by `slack`
    of the range. Returns `{ reliable, outside: [{ field, value, range }] }`; `reliable` is false for
    families with too few clips.
    """
    opts = default(opts, Obj())
    slack = opts.slack
    if slack is undefined:
        slack = 0.5
    p = soundProfile(id)
    outside = []
    def check(field, value=undefined, range_=undefined):
        if not truthy(range_) or not is_finite(value):
            return
        pad = slack * (range_[2] - range_[1]) + 1e-6 + 0.02 * abs(range_[0])
        if value < range_[1] - pad or value > range_[2] + pad:
            outside.append(Obj(field=field, value=value, range=range_))
    for k, r in entries(p):
        if isinstance(r, list):
            check(k, at(measured, k), r)
    for k, r in entries(p.bands):
        check(f"bands.{text(k)}", get(measured.bands, k), r)
    return Obj(reliable=p.clips >= LEARNED_NOTE.minimumClips, outside=outside)

