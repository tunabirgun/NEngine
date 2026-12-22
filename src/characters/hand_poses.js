/**
 * NEngine Hand Pose Library — Named Postures & Articulated Equivalents of the Mitt Presets
 *
 * Angles are degrees in the order of `createHandPose`: thumb `[CMC flexion, CMC palmar
 * abduction, MCP, IP]`, fingers `[MCP, PIP, DIP, abduction]`. Grips were closed onto their
 * object with `hand_grasp.js` from seeds taken from recorded daily-life postures
 * (Jarque-Bou et al. 2019), so each one fits its stated size without penetration.
 *
 * `contact` is the point of the hand that lands on the pose target: the centre of a held
 * object, the palm for resting postures, and the key plane for typing.
 */

import { createHandPose, defineLegacyAnchors } from './hand_model.js';

const P = createHandPose;

/** Frozen named hand poses, usable by name or value in `pose.hands[i].shape`. */
export const HAND_POSES = Object.freeze({
  // Rest and gesture. Finger angles follow the measured rest, flat and fist postures.
  relaxed: P({ thumb: [8, 8, 10, 16], index: [26, 28, 13], middle: [31, 31, 18], ring: [34, 31, 20], little: [37, 28, 15], arch: 10, contact: [0, -0.02, 0.062] }),
  flat_rest: P({ thumb: [-4, -12, 4, 2], index: [9.4, 5, 3], middle: [9.1, 5, 3], ring: [8.8, 5, 3], little: [9.3, 5, 3], arch: 0, contact: [0, -0.0205, 0.055] }),
  palm_open: P({ thumb: [-2, 4, 4, 10], index: [10, 10, 5, 4], middle: [11, 12, 6, 0], ring: [13, 12, 7, 3], little: [16, 12, 6, 7], arch: 4, contact: [0, -0.0205, 0.06] }),
  splay: P({ thumb: [-16, -4, 2, 6], index: [4, 4, 3, 13], middle: [3, 3, 3, 1], ring: [4, 4, 3, 11], little: [6, 6, 4, 21], arch: 0, contact: [0, -0.0205, 0.06] }),
  fist: P({ thumb: [18, 34.2, 30, 40.7], index: [72, 104, 70], middle: [80, 104, 70], ring: [86, 98, 70], little: [88, 90, 58.9], arch: 16, contact: [0, -0.03, 0.066] }),
  point: P({ thumb: [53, 39.4, 25.4, 42.6], index: [8, 8, 5, 1], middle: [80, 104, 70], ring: [86, 98, 70], little: [88, 90, 58.6], arch: 14, contact: [0, -0.03, 0.066] }),
  // Pinches, closed on 3 mm (`pinch`, `key_pinch`), 12 mm (`chuck`) and an 8.4 mm pen (`tripod`).
  pinch: P({ thumb: [45.5, 11.9, -10.1, -20.1], index: [46.6, 36.3, 24, -10.5], middle: [32.4, 39.1, 23.5], ring: [26.5, 35.2, 21.6], little: [23.6, 31.3, 19.6], arch: 9.9, contact: [0.0236, -0.0549, 0.0935] }),
  chuck: P({ thumb: [38.4, 32, 30.9, -30], index: [44.5, 32.2, 21.3, -1.9], middle: [49.6, 33.6, 22.2, -4.6], ring: [34.2, 39.2, 24], little: [30.6, 35.6, 22.4], arch: 13.2, contact: [0.0162, -0.0581, 0.0943] }),
  tripod: P({ thumb: [31.2, 15.9, -2.2, 10.4], index: [38.6, 52.3, 34.5, -3.4], middle: [68.9, 21.9, 14.4, 5.8], ring: [71.9, 68, 44.9], little: [74.9, 64, 42.2], arch: 18, contact: [0.026, -0.052, 0.0906] }),
  key_pinch: P({ thumb: [19.3, -1.8, 9.8, -4.5], index: [45, 62, 38], middle: [54, 68, 42], ring: [56, 70, 44], little: [58, 66, 42], arch: 12, contact: [0.0366, -0.0386, 0.105] }),
  // Bars and vessels; the suffix is the radius in millimetres.
  power_10: P({ thumb: [38.4, 37.8, 23.6, 24.4], index: [56.1, 75.8, 45.4], middle: [70.1, 80.5, 54.9], ring: [66, 85.5, 44.9], little: [48, 85.4, 11.6], arch: 10, contact: [0, -0.0293, 0.0725] }),
  power_16: P({ thumb: [29, 39.1, 20.5, 34.5], index: [51.7, 43.4, 56.4], middle: [62.9, 50.6, 59.9], ring: [58.9, 55.1, 53.4], little: [43.7, 53.4, 28.9], arch: 10, contact: [0, -0.0367, 0.0728] }),
  power_25: P({ thumb: [23.1, 44, 4, 27.2], index: [45.1, 27, 26.5], middle: [54.4, 27, 42], ring: [51.1, 27, 42.8], little: [39, 27, 19.5], arch: 10, contact: [0, -0.0504, 0.0742] }),
  power_36: P({ thumb: [9.2, 48, -4, 13.4], index: [29.2, 40, 20], middle: [36.8, 40, 20], ring: [33.3, 40, 20], little: [22.3, 40, 20], arch: 10, contact: [0, -0.0671, 0.076] }),
  hook: P({ thumb: [4, 6, 8, 16], index: [14, 88, 46], middle: [16, 90, 50], ring: [17, 90, 50], little: [18, 84, 46], arch: 8, contact: [0, -0.034, 0.098] }),
  cup_handle: P({ thumb: [41.1, 23.7, 11.3, 17.4], index: [54.4, 94.6, 59.4], middle: [62.2, 104, 60], ring: [66, 80, 48], little: [68, 76, 46], arch: 10, contact: [0.018, -0.0261, 0.082] }),
  // Everyday objects.
  book_hold: P({ thumb: [44.1, 32.5, 6.7, -5.3], index: [52.1, 17.5, 11.5, 1.3], middle: [55.4, 21, 13.9, 1.5], ring: [47.5, 17.4, 9.2], little: [32.1, 18.4, 9.2], arch: 6, contact: [0.0166, -0.0655, 0.0879] }),
  phone_hold: P({ thumb: [32.6, 28.2, 44.7, -7.1], index: [11, 10, 46], middle: [17.7, 20.6, 46], ring: [16.4, 43.3, 46], little: [9.4, 10, 46], arch: 6, contact: [0.004, -0.0229, 0.0785] }),
  cigar_hold: P({ thumb: [14, 18, 8, 20], index: [20, 26, 12, 8.7], middle: [24, 26, 13, -6.2], ring: [44, 48, 30], little: [52, 48, 30], arch: 12, contact: [0.0197, -0.0251, 0.1267] }),
  pipe_hold: P({ thumb: [45.6, 38, 4, 24.6], index: [72, 26, 60], middle: [61.4, 26, 60], ring: [56.2, 26, 60], little: [80, 78, 58], arch: 18, contact: [0.002, -0.045, 0.074] }),
  cane_crook: P({ thumb: [37.4, 38, 13.3, 50.5], index: [50.7, 67.2, 49.4], middle: [66.4, 73.3, 55], ring: [65.9, 74.9, 52.3], little: [52.1, 73.6, 21.2], arch: 10, contact: [0, -0.0312, 0.0725] }),
  cane_derby: P({ thumb: [30.8, 37.5, 23.8, 47], index: [34, 30, 16], middle: [66.5, 67.2, 55], ring: [61.2, 72.1, 47.3], little: [41.6, 73.9, 12.4], arch: 10, contact: [0, -0.0323, 0.0725] }),
  // Desk work: fingertips level on the key plane, and an arched palm over a mouse.
  key_home: P({ thumb: [14, 30, 6, 12], index: [26.1, 40, 20], middle: [20.3, 48, 26], ring: [17.3, 46, 24], little: [26.2, 34, 18], arch: 8, contact: [0, -0.047, 0.119] }),
  mouse_grip: P({ thumb: [6, 26, 8, 14], index: [9.6, 24, 12, 4], middle: [6.5, 27, 14, -2], ring: [0, 34, 18, 3], little: [-1.1, 34, 18, 8], arch: 10, contact: [0, -0.0185, 0.078] }),
  // Counting; five is `splay` with an easy thumb.
  count_one: P({ thumb: [53, 39.4, 25.4, 42.6], index: [8, 8, 5, 1], middle: [80, 104, 70], ring: [86, 98, 70], little: [88, 90, 58.6], arch: 14, contact: [0, -0.03, 0.066] }),
  count_two: P({ thumb: [55, 26.5, 10.3, 31.7], index: [5, 6, 4, 7], middle: [5, 6, 4, -5], ring: [86, 98, 70], little: [88, 90, 58.6], arch: 14, contact: [0, -0.03, 0.066] }),
  count_three: P({ thumb: [54, 24, 18, 48], index: [4, 6, 4, 7], middle: [4, 6, 4], ring: [8, 8, 5, 7], little: [88, 90, 58.6], arch: 14, contact: [0, -0.03, 0.066] }),
  count_four: P({ thumb: [44, 24, 18, 46], index: [3, 5, 3, 8], middle: [3, 5, 3, 1], ring: [4, 5, 3, 7], little: [6, 7, 4, 12], arch: 10, contact: [0, -0.03, 0.066] }),
  count_five: P({ thumb: [-10, 0, 2, 6], index: [4, 6, 3, 10], middle: [4, 5, 3, 1], ring: [5, 6, 3, 8], little: [7, 8, 4, 16], arch: 0, contact: [0, -0.03, 0.066] }),
});

/** Names of all library poses. */
export const HAND_POSE_NAMES = Object.freeze(Object.keys(HAND_POSES));

// Mitt presets with a direct articulated counterpart. Free gestures keep the mitt's contact
// point, so the wrist follows the same path; held objects use the centre of the grip.
const mitt = (curl, cup, thumbAbduct, thumbOppose, grasp) => ({ curl, cup, thumbAbduct, thumbOppose, grasp });
const at = (pose, contact) => ({ joints: pose.joints, contact });
const free = (thumb, index, middle, ring, little, arch, contact) => P({ thumb, index, middle, ring, little, arch, contact });

defineLegacyAnchors([
  [mitt(0.5, 0.28, 0.12, 0.25, [0, -0.02, 0.062]), HAND_POSES.relaxed],
  [mitt(0.12, 0.05, 0.25, 0.1, [0, -0.014, 0.055]), HAND_POSES.flat_rest],
  [mitt(1.2, 0.45, 0.35, 1.1, [0, -0.026, 0.07]), HAND_POSES.tripod],
  [mitt(0.6, 0.2, 0.25, 0.2, [0, -0.03, 0.095]), HAND_POSES.key_home],
  [mitt(1.45, 0.4, 0.22, 1.08, [0, -0.024, 0.058]), HAND_POSES.power_10],
  [mitt(0.9, 0.55, 0.3, 0.6, [0, -0.024, 0.062]), HAND_POSES.power_36],
  [mitt(0.25, 0.1, 0.4, 0.3, [0, -0.016, 0.06]), at(HAND_POSES.book_hold, [0, -0.02, 0.066])],
  [mitt(0.1, 0.1, 0.6, 0.05, [0, -0.014, 0.06]), at(HAND_POSES.palm_open, [0, -0.014, 0.06])],
  [mitt(1.5, 0.45, 0.2, 1.15, [0, -0.025, 0.056]), HAND_POSES.power_16],
  // Gesture shapes.
  [mitt(0.1, 0.08, 0.56, 0.06, [0, -0.014, 0.06]), at(HAND_POSES.palm_open, [0, -0.014, 0.06])],
  [mitt(0.2, 0.18, 0.48, 0.14, [0, -0.016, 0.06]), free([2, 6, 6, 12], [16, 18, 9, 3], [18, 20, 11], [21, 20, 11, 2], [25, 18, 10, 5], 6, [0, -0.016, 0.06])],
  [mitt(1.52, 0.44, 0.18, 1.12, [0, -0.025, 0.056]), at(HAND_POSES.fist, [0, -0.025, 0.056])],
  [mitt(1.05, 0.34, 0.24, 0.85, [0, -0.022, 0.072]), at(HAND_POSES.point, [0, -0.022, 0.072])],
  [mitt(0.18, 0.14, 0.42, 0.15, [0, -0.016, 0.062]), free([2, 4, 6, 12], [14, 16, 8, 3], [16, 18, 10], [18, 18, 10, 2], [22, 16, 9, 5], 5, [0, -0.016, 0.062])],
  [mitt(1.18, 0.42, 0.28, 0.52, [0, -0.024, 0.06]), free([12, 14, 12, 24], [58, 78, 42], [66, 80, 46], [70, 78, 46], [70, 72, 40], 12, [0, -0.024, 0.06])],
  [mitt(0.12, 0.06, 0.46, 0.08, [0, -0.014, 0.06]), free([0, 0, 4, 8], [7, 8, 4, 2], [8, 9, 5], [9, 9, 5, 1], [11, 9, 5, 3], 2, [0, -0.014, 0.06])],
  [mitt(0.42, 0.26, 0.24, 0.34, [0, -0.018, 0.064]), free([8, 10, 10, 16], [26, 28, 13], [30, 30, 17], [34, 29, 18], [37, 27, 14], 8, [0, -0.018, 0.064])],
  [mitt(0.32, 0.3, 0.32, 0.28, [0, -0.018, 0.06]), free([6, 10, 8, 14], [18, 22, 11, 2], [21, 24, 13], [24, 24, 14, 1], [28, 22, 12, 3], 9, [0, -0.02, 0.06])],
  [mitt(0.24, 0.18, 0.34, 0.2, [0, -0.016, 0.06]), free([2, 4, 6, 12], [12, 14, 7, 2], [13, 15, 8], [15, 15, 8, 1], [18, 14, 7, 3], 4, [0, -0.0195, 0.06])],
  [mitt(0.26, 0.22, 0.32, 0.22, [0, -0.016, 0.06]), free([3, 5, 6, 12], [13, 15, 8, 2], [14, 17, 9], [16, 17, 9, 1], [19, 15, 8, 3], 5, [0, -0.0195, 0.06])],
  [mitt(0.46, 0.28, 0.26, 0.3, [0, -0.018, 0.062]), free([8, 9, 10, 16], [28, 30, 14], [33, 32, 18], [37, 31, 20], [40, 28, 15], 9, [0, -0.02, 0.062])],
  [mitt(0.92, 0.54, 0.28, 0.64, [0, -0.024, 0.062]), HAND_POSES.power_36],
]);
