# SPDX-License-Identifier: MIT
# Translated from src/characters/grasp_types.js. Do not edit.
"""Single-hand grasp vocabulary, numbered as in Feix et al., figures 4 and 5.
The dimensions and selection cutoffs are animation defaults in metres.
Active digits are load contacts, thumb first. Other fingers must stay clear.
"""
from ..js import (Map, Obj, RangeError, at, default, div, fields, freeze_data, is_finite, is_integer, merge, nil,
    number, undefined)
entries = [
# id, name, class, opposition, thumb, digits, geometry, aperture, length
[1, "large_diameter", "power", "palm", "abducted", "01234", "cylinder", 0.068, 0.12], [2, "small_diameter", "power",
    "palm", "abducted", "01234", "cylinder", 0.018, 0.11], [3, "medium_wrap", "power", "palm", "abducted", "01234",
    "cylinder", 0.036, 0.11], [4, "adducted_thumb", "power", "palm", "adducted", "1234", "cylinder", 0.032, 0.16], [5,
    "light_tool", "power", "palm", "adducted", "01234", "cylinder", 0.016, 0.14], [6, "prismatic_4_finger", "precision",
    "pad", "abducted", "01234", "prism", 0.016, 0.095], [7, "prismatic_3_finger", "precision", "pad", "abducted",
    "0123", "prism", 0.014, 0.070], [8, "prismatic_2_finger", "precision", "pad", "abducted", "012", "prism", 0.012,
    0.046], [9, "palmar_pinch", "precision", "pad", "abducted", "01", "prism", 0.01, 0.023], [10, "power_disk", "power",
    "palm", "abducted", "01234", "disk", 0.078, 0.022], [11, "power_sphere", "power", "palm", "abducted", "01234",
    "sphere", 0.070, 0.070], [12, "precision_disk", "precision", "pad", "abducted", "01234", "disk", 0.064, 0.014], [13,
    "precision_sphere", "precision", "pad", "abducted", "01234", "sphere", 0.062, 0.062], [14, "tripod", "precision",
    "pad", "abducted", "012", "sphere", 0.028, 0.028], [15, "fixed_hook", "power", "palm", "adducted", "1234",
    "cylinder", 0.014, 0.10], [16, "lateral", "intermediate", "side", "adducted", "01", "key", 0.004, 0.025], [17,
    "index_finger_extension", "power", "palm", "adducted", "0234", "cylinder", 0.028, 0.15], [18, "extension_type",
    "power", "pad", "abducted", "01234", "sheet", 0.018, 0.105], [19, "distal_type", "power", "pad", "abducted",
    "01234", "prism", 0.032, 0.094], [20, "writing_tripod", "precision", "side", "abducted", "012", "pen", 0.009,
    0.14], [21, "tripod_variation", "intermediate", "side", "abducted", "0123", "pen", 0.012, 0.16], [22,
    "parallel_extension", "precision", "pad", "adducted", "01234", "sheet", 0.006, 0.11], [23, "adduction_grip",
    "intermediate", "side", "abducted", "12", "cylinder", 0.012, 0.10], [24, "tip_pinch", "precision", "pad",
    "abducted", "01", "prism", 0.004, 0.012], [25, "lateral_tripod", "intermediate", "side", "adducted", "012", "pen",
    0.009, 0.13], [26, "sphere_4_finger", "power", "pad", "abducted", "0123", "sphere", 0.058, 0.058], [27, "quadpod",
    "precision", "pad", "abducted", "0123", "sphere", 0.044, 0.044], [28, "sphere_3_finger", "power", "pad", "abducted",
    "012", "sphere", 0.046, 0.046], [29, "stick", "intermediate", "side", "adducted", "01", "cylinder", 0.009,
    0.11], [30, "palmar", "power", "palm", "adducted", "01234", "sheet", 0.016, 0.12], [31, "ring", "power", "pad",
    "abducted", "01", "cylinder", 0.035, 0.14], [32, "ventral", "intermediate", "side", "adducted", "01", "pen", 0.01,
    0.14], [33, "inferior_pincer", "precision", "pad", "abducted", "01", "sphere", 0.024, 0.024]]
GRASP_TYPES = freeze_data([freeze_data(Obj(id=id, name=name, kind=kind, opposition=opposition, thumb=thumb,
    active=freeze_data([number(v) for v in digits]), geometry=geometry, aperture=aperture, length=length)) for id, name,
    kind, opposition, thumb, digits, geometry, aperture, length in entries])
names = Map([[p.name, p] for p in GRASP_TYPES])

def graspType(value):
    profile = at(GRASP_TYPES, value - 1) if is_integer(value) else names.get(value)
    if not profile:
        raise RangeError("Expected a GRASP number from 1 to 33 or a registered grasp name")
    return profile

def selectGrasp(opts=undefined):
    """Pick by task, then object section and available span relative to the hand."""
    type_, geometry, gripShape, task, diameter, radius, thickness, length, width, scale = fields(opts,
        graspType=undefined, geometry="cylinder", gripShape=undefined, task=undefined, diameter=undefined,
        radius=undefined, thickness=undefined, length=undefined, width=undefined, scale=1)
    if gripShape is undefined:
        gripShape = geometry
    for value in [diameter, radius, thickness, length, width, scale]:
        if not nil(value) and (not is_finite(value) or value <= 0):
            raise RangeError("Expected positive finite grasp dimensions")
    if not nil(type_):
        return graspType(type_)
    if names.has(task):
        return names.get(task)
    if task == "write" or gripShape == "pen":
        return graspType(20)
    if task == "hook":
        return graspType(15)
    if task == "key" or gripShape == "key" or gripShape == "strap":
        return graspType(16)
    if task == "scissors":
        return graspType(19)
    if task == "pinch" or gripShape == "pinch":
        return graspType(24)
    d = div((default(thickness, 0.036) if nil(radius) else 2 * radius) if nil(diameter) else diameter, scale)
    span = div(default(default(length, width), 0.11), scale)
    precision = task == "precision"
    if gripShape == "sphere":
        return graspType(11 if task == "power" else 14 if d < 0.035 else 27 if d < 0.055 else 13 if precision else 11)
    if gripShape == "disk" or gripShape == "disc":
        # A coin is pinched at two points on its rim, even though the object
        # itself is still a disk. Preserve the curved proxy for collision tests.
        if d < 0.04 and task != "power":
            return freeze_data(merge(graspType(24), geometry="disk", aperture=0.036, length=0.003))
        return graspType(12 if precision or task != "power" and d < 0.055 else 10)
    if gripShape == "sheet":
        return graspType(18 if task == "power" else 22)
    if gripShape == "ring":
        return graspType(31)
    if gripShape == "prism" or gripShape == "slab":
        return graspType(24 if span < 0.018 else 9 if span < 0.032 else 8 if span < 0.056 else 7 if span < 0.078 else 6)
    if gripShape != "cylinder" and gripShape != "bar":
        raise RangeError("Unknown grip geometry")
    if precision or task != "power" and span < 0.048:
        return graspType(29 if d <= 0.014 else 31)
    return graspType(2 if d <= 0.026 else 1 if d >= 0.055 else 3)

