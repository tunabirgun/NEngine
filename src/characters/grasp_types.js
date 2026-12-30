/**
 * Single-hand grasp vocabulary, numbered as in Feix et al., figures 4 and 5.
 * The dimensions and selection cutoffs are animation defaults in metres.
 * Active digits are load contacts, thumb first. Other fingers must stay clear.
 */
const entries = [
  // id, name, class, opposition, thumb, digits, geometry, aperture, length
  [1, 'large_diameter', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.068, 0.12],
  [2, 'small_diameter', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.018, 0.11],
  [3, 'medium_wrap', 'power', 'palm', 'abducted', '01234', 'cylinder', 0.036, 0.11],
  [4, 'adducted_thumb', 'power', 'palm', 'adducted', '1234', 'cylinder', 0.032, 0.16],
  [5, 'light_tool', 'power', 'palm', 'adducted', '01234', 'cylinder', 0.016, 0.14],
  [6, 'prismatic_4_finger', 'precision', 'pad', 'abducted', '01234', 'prism', 0.016, 0.095],
  [7, 'prismatic_3_finger', 'precision', 'pad', 'abducted', '0123', 'prism', 0.014, 0.070],
  [8, 'prismatic_2_finger', 'precision', 'pad', 'abducted', '012', 'prism', 0.012, 0.046],
  [9, 'palmar_pinch', 'precision', 'pad', 'abducted', '01', 'prism', 0.01, 0.023],
  [10, 'power_disk', 'power', 'palm', 'abducted', '01234', 'disk', 0.078, 0.022],
  [11, 'power_sphere', 'power', 'palm', 'abducted', '01234', 'sphere', 0.070, 0.070],
  [12, 'precision_disk', 'precision', 'pad', 'abducted', '01234', 'disk', 0.064, 0.014],
  [13, 'precision_sphere', 'precision', 'pad', 'abducted', '01234', 'sphere', 0.062, 0.062],
  [14, 'tripod', 'precision', 'pad', 'abducted', '012', 'sphere', 0.028, 0.028],
  [15, 'fixed_hook', 'power', 'palm', 'adducted', '1234', 'cylinder', 0.014, 0.10],
  [16, 'lateral', 'intermediate', 'side', 'adducted', '01', 'key', 0.004, 0.025],
  [17, 'index_finger_extension', 'power', 'palm', 'adducted', '0234', 'cylinder', 0.028, 0.15],
  [18, 'extension_type', 'power', 'pad', 'abducted', '01234', 'sheet', 0.018, 0.105],
  [19, 'distal_type', 'power', 'pad', 'abducted', '01234', 'prism', 0.032, 0.094],
  [20, 'writing_tripod', 'precision', 'side', 'abducted', '012', 'pen', 0.009, 0.14],
  [21, 'tripod_variation', 'intermediate', 'side', 'abducted', '0123', 'pen', 0.012, 0.16],
  [22, 'parallel_extension', 'precision', 'pad', 'adducted', '01234', 'sheet', 0.006, 0.11],
  [23, 'adduction_grip', 'intermediate', 'side', 'abducted', '12', 'cylinder', 0.012, 0.10],
  [24, 'tip_pinch', 'precision', 'pad', 'abducted', '01', 'prism', 0.004, 0.012],
  [25, 'lateral_tripod', 'intermediate', 'side', 'adducted', '012', 'pen', 0.009, 0.13],
  [26, 'sphere_4_finger', 'power', 'pad', 'abducted', '0123', 'sphere', 0.058, 0.058],
  [27, 'quadpod', 'precision', 'pad', 'abducted', '0123', 'sphere', 0.044, 0.044],
  [28, 'sphere_3_finger', 'power', 'pad', 'abducted', '012', 'sphere', 0.046, 0.046],
  [29, 'stick', 'intermediate', 'side', 'adducted', '01', 'cylinder', 0.009, 0.11],
  [30, 'palmar', 'power', 'palm', 'adducted', '01234', 'sheet', 0.016, 0.12],
  [31, 'ring', 'power', 'pad', 'abducted', '01', 'cylinder', 0.035, 0.14],
  [32, 'ventral', 'intermediate', 'side', 'adducted', '01', 'pen', 0.01, 0.14],
  [33, 'inferior_pincer', 'precision', 'pad', 'abducted', '01', 'sphere', 0.024, 0.024],
];
export const GRASP_TYPES = Object.freeze(entries.map(([id, name, kind, opposition, thumb, digits, geometry, aperture, length]) =>
  Object.freeze({ id, name, kind, opposition, thumb, active: Object.freeze(Array.from(digits, Number)), geometry, aperture, length })));
const names = new Map(GRASP_TYPES.map(p => [p.name, p]));
export function graspType(value) {
  const profile = Number.isInteger(value) ? GRASP_TYPES[value - 1] : names.get(value);
  if (!profile) throw new RangeError('Expected a GRASP number from 1 to 33 or a registered grasp name');
  return profile;
}

/** Pick by task, then object section and available span relative to the hand. */
export function selectGrasp({ graspType: type, geometry = 'cylinder', gripShape = geometry, task,
  diameter, radius, thickness, length, width, scale = 1 } = {}) {
  for (const value of [diameter, radius, thickness, length, width, scale]) {
    if (value != null && (!Number.isFinite(value) || value <= 0)) throw new RangeError('Expected positive finite grasp dimensions');
  }
  if (type != null) return graspType(type);
  if (names.has(task)) return names.get(task);
  if (task === 'write' || gripShape === 'pen') return graspType(20);
  if (task === 'hook') return graspType(15);
  if (task === 'key' || gripShape === 'key' || gripShape === 'strap') return graspType(16);
  if (task === 'scissors') return graspType(19);
  if (task === 'pinch' || gripShape === 'pinch') return graspType(24);
  const d = (diameter ?? (radius == null ? thickness ?? 0.036 : 2 * radius)) / scale;
  const span = (length ?? width ?? 0.11) / scale;
  const precision = task === 'precision';
  if (gripShape === 'sphere') return graspType(task === 'power' ? 11 : d < 0.035 ? 14 : d < 0.055 ? 27 : precision ? 13 : 11);
  if (gripShape === 'disk' || gripShape === 'disc') {
    // A coin is pinched at two points on its rim, even though the object
    // itself is still a disk. Preserve the curved proxy for collision tests.
    if (d < 0.04 && task !== 'power') return Object.freeze({ ...graspType(24), geometry: 'disk', aperture: 0.036, length: 0.003 });
    return graspType(precision || (task !== 'power' && d < 0.055) ? 12 : 10);
  }
  if (gripShape === 'sheet') return graspType(task === 'power' ? 18 : 22);
  if (gripShape === 'ring') return graspType(31);
  if (gripShape === 'prism' || gripShape === 'slab')
    return graspType(span < 0.018 ? 24 : span < 0.032 ? 9 : span < 0.056 ? 8 : span < 0.078 ? 7 : 6);
  if (gripShape !== 'cylinder' && gripShape !== 'bar') throw new RangeError('Unknown grip geometry');
  if (precision || (task !== 'power' && span < 0.048)) return graspType(d <= 0.014 ? 29 : 31);
  return graspType(d <= 0.026 ? 2 : d >= 0.055 ? 1 : 3);
}
