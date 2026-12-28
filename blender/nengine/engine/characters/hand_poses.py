# SPDX-License-Identifier: MIT
# Translated from src/characters/hand_poses.js. Do not edit.
"""NEngine Hand Pose Library — Named Postures & Articulated Equivalents of the Mitt Presets

Angles are degrees in the order of `createHandPose`: thumb `[CMC flexion, CMC palmar
abduction, MCP, IP]`, fingers `[MCP, PIP, DIP, abduction]`. Grips were closed onto their
object with `hand_grasp.js` from seeds taken from recorded daily-life postures
(Jarque-Bou et al. 2019), so each one fits its stated size without penetration.

`contact` is the point of the hand that lands on the pose target: the centre of a held
object, the palm for resting postures, and the key plane for typing.
"""
import math
from ..js import Obj, freeze_data, keys, undefined
from .hand_model import OPEN_HAND, createHandPose, defineLegacyAnchors

P = createHandPose

# Frozen named hand poses, usable by name or value in `pose.hands[i].shape`.
HAND_POSES = freeze_data(Obj(
# Rest and gesture. Finger angles follow the measured rest, flat and fist postures.
relaxed=P(Obj(thumb=[10, 10, 10, 16], index=[26, 28, 13], middle=[31, 31, 18], ring=[34, 31, 20], little=[37, 28, 15],
    arch=10, contact=[0, -0.02, 0.062])), flat_rest=P(Obj(thumb=[-4, -12, 4, 2], index=[9.3, 5, 3], middle=[8.4, 5, 3],
    ring=[8.4, 5, 3], little=[9, 5, 3], arch=0, contact=[0, -0.0215, 0.055])), palm_open=P(Obj(thumb=[-2, 4, 4, 10],
    index=[10, 10, 5, 4], middle=[11, 12, 6, 0], ring=[13, 12, 7, 3], little=[16, 12, 6, 7], arch=4, contact=[0,
    -0.0205, 0.06])), splay=P(Obj(thumb=[-16, -4, 2, 6], index=[4, 4, 3, 13], middle=[3, 3, 3, 1], ring=[4, 4, 3, 11],
    little=[6, 6, 4, 21], arch=0, contact=[0, -0.0215, 0.06])), fist=P(Obj(thumb=[35, 28, 16, 22], index=[72, 104, 70],
    middle=[80, 104, 70], ring=[86, 96, 66], little=[88, 90, 60], arch=16, contact=[0, -0.03,
    0.066])), point=P(Obj(thumb=[26, 28.3, 24, 31.9], index=[8, 8, 5, 1], middle=[80, 104, 70], ring=[86, 96, 66],
    little=[88, 90, 60], arch=14, contact=[0, -0.03, 0.066])), 
# Pinches, closed on 3 mm (`pinch`, `key_pinch`), 12 mm (`chuck`) and an 8.4 mm pen (`tripod`).
pinch=P(Obj(thumb=[49.4, 10.4, -22, -15.7], index=[48.2, 33.4, 22, -11.8], middle=[32.4, 39.1, 23.5], ring=[26.5, 35.2,
    21.6], little=[23.6, 31.3, 19.6], arch=9.9, contact=[0.0261, -0.053, 0.093])), chuck=P(Obj(thumb=[49.8, 16.6, -8.4,
    -21], index=[43.8, 29.3, 19.3, -5], middle=[49.6, 27.9, 18.4, -5.9], ring=[34.2, 39.2, 24], little=[30.6, 35.6,
    22.4], arch=13.2, contact=[0.017, -0.058, 0.0965])), tripod=P(Obj(thumb=[20.9, 14.8, 13.4, 1.3], index=[41.8, 49.9,
    32.9, -8.8], middle=[68.9, 30, 19.8, 2.5], ring=[71.9, 68, 44.9], little=[74.9, 64, 42.2], arch=18, contact=[0.0284,
    -0.0485, 0.0909])), key_pinch=P(Obj(thumb=[19.5, -2.8, 10.9, -20.1], index=[45, 62, 38], middle=[54, 68, 42],
    ring=[56, 70, 44], little=[58, 66, 42], arch=12, contact=[0.0403, -0.0383, 0.1066])), 
# Bars and vessels; the suffix is the radius in millimetres.
power_10=P(Obj(thumb=[30.2, 30.9, 17.2, 23.2], index=[53.9, 74.3, 36.6], middle=[65.3, 85.5, 34], ring=[58.3, 91.1,
    19.6], little=[39, 90.3, 7], arch=10, contact=[0, -0.0291, 0.073])), power_16=P(Obj(thumb=[22, 36.9, 20.5, 45.6],
    index=[49.7, 43.8, 51.2], middle=[59, 57.1, 47.4], ring=[52.8, 62.1, 36.8], little=[36.7, 61.5, 8.9], arch=10,
    contact=[0, -0.0365, 0.0733])), power_25=P(Obj(thumb=[24.4, 44, 4.2, 28.9], index=[43.6, 27, 23.8], middle=[52.3,
    27, 45], ring=[47.6, 27, 44.9], little=[35.6, 27, 19.5], arch=10, contact=[0, -0.0504,
    0.0747])), power_36=P(Obj(thumb=[6.1, 48, -4, 16.6], index=[29.2, 40, 20], middle=[35.8, 40, 20], ring=[31.4, 40,
    20], little=[21, 40, 20], arch=10, contact=[0, -0.0671, 0.0765])), hook=P(Obj(thumb=[4, 6, 8, 16], index=[14, 88,
    46], middle=[16, 90, 50], ring=[17, 90, 50], little=[18, 84, 46], arch=8, contact=[0, -0.034,
    0.098])), cup_handle=P(Obj(thumb=[20, 7.8, 0.6, 28.9], index=[55.4, 85.8, 57.9], middle=[60, 102.6, 43.8],
    ring=[62.3, 104, 60], little=[68, 76, 46], arch=10, contact=[0.018, -0.0269, 0.082])), 
# Everyday objects.
book_hold=P(Obj(thumb=[41.2, 32.7, 0.6, -4.5], index=[61.5, 7, 4.6, 1.5], middle=[61.6, 16.4, 10.8, 1.8], ring=[51.2,
    17.4, 9.2], little=[35.7, 18.4, 9.2], arch=6, contact=[0.0177, -0.0692, 0.0835])), phone_hold=P(Obj(thumb=[13.7,
    21.8, 31.7, 32.8], index=[8.6, 10, 7.5], middle=[15.3, 10, 46], ring=[14.7, 27.1, 46], little=[9.4, 10, 46], arch=6,
    contact=[0.004, -0.0239, 0.08])), cigar_hold=P(Obj(thumb=[14, 18, 8, 20], index=[20, 26, 12, 9.7], middle=[24, 26,
    13, -6.9], ring=[44, 48, 30], little=[52, 48, 30], arch=12, contact=[0.0212, -0.0251,
    0.1275])), pipe_hold=P(Obj(thumb=[34.3, 35.7, 6.9, 26.4], index=[74.9, 25.9, 50.9, 1], middle=[60.1, 25.9, 60],
    ring=[53.3, 30.8, 60, 0.8], little=[80, 78, 54], arch=18, contact=[0.002, -0.0454,
    0.074])), cane_crook=P(Obj(thumb=[31, 27.1, 11.4, 23.7], index=[48.3, 65.6, 44.1], middle=[62.2, 78.5, 36.4],
    ring=[58.3, 82.5, 26.7], little=[44.9, 79.9, 7], arch=10, contact=[0, -0.031,
    0.073])), cane_derby=P(Obj(thumb=[26.4, 25.3, 9.7, 41.5], index=[34, 30, 16], middle=[62.6, 72.3, 38.8], ring=[53.6,
    79.5, 23.3], little=[33.8, 78.7, 7], arch=10, contact=[0, -0.0322, 0.073])), 
# Desk work: fingertips level on the key plane, and an arched palm over a mouse.
key_home=P(Obj(thumb=[14, 30, 6, 12], index=[30.8, 40, 20], middle=[21.7, 48, 26], ring=[20.3, 46, 24], little=[28.7,
    34, 18], arch=8, contact=[0, -0.047, 0.1169])), mouse_grip=P(Obj(thumb=[6, 26, 8, 14], index=[11.1, 24, 12, 4],
    middle=[6.8, 27, 14, -2], ring=[1.7, 34, 18, 3], little=[1.2, 34, 18, 8], arch=10, contact=[0, -0.0195, 0.078])), 
# Counting; five is `splay` with an easy thumb.
count_one=P(Obj(thumb=[26, 28.3, 24, 31.9], index=[8, 8, 5, 1], middle=[80, 104, 70], ring=[86, 96, 66], little=[88, 90,
    60], arch=14, contact=[0, -0.03, 0.066])), count_two=P(Obj(thumb=[48.1, 34.4, 21.4, 40], index=[5, 6, 4, 7],
    middle=[5, 6, 4, -5], ring=[86, 96, 66], little=[88, 90, 60], arch=14, contact=[0, -0.03,
    0.066])), count_three=P(Obj(thumb=[62, 39.6, 49.7, -4.3], index=[4, 6, 4, 7], middle=[4, 6, 4], ring=[8, 8, 5, 7],
    little=[88, 90, 60], arch=14, contact=[0, -0.03, 0.066])), count_four=P(Obj(thumb=[56, 20, 28, 40], index=[3, 5, 3,
    8], middle=[3, 5, 3, 1], ring=[4, 5, 3, 7], little=[6, 7, 4, 12], arch=12, contact=[0, -0.03,
    0.066])), count_five=P(Obj(thumb=[-10, 0, 2, 6], index=[4, 6, 3, 10], middle=[4, 5, 3, 1], ring=[5, 6, 3, 8],
    little=[7, 8, 4, 16], arch=0, contact=[0, -0.03, 0.066]))))

OPEN_HAND.set(HAND_POSES.palm_open.joints)
OPEN_HAND[1] = 26 * math.pi / 180  # a reaching thumb stands off the palm

# Names of all library poses.
HAND_POSE_NAMES = freeze_data(keys(HAND_POSES))

# Mitt presets with a direct articulated counterpart. Free gestures keep the mitt's contact
# point, so the wrist follows the same path; held objects use the centre of the grip.
def mitt(curl, cup, thumbAbduct, thumbOppose, grasp):
    return Obj(curl=curl, cup=cup, thumbAbduct=thumbAbduct, thumbOppose=thumbOppose, grasp=grasp)

def at(pose=undefined, contact=undefined, *_):
    return Obj(joints=pose.joints, contact=contact)

def free(thumb, index=undefined, middle=undefined, ring=undefined, little=undefined, arch=undefined, contact=undefined):
    return P(Obj(thumb=thumb, index=index, middle=middle, ring=ring, little=little, arch=arch, contact=contact))

defineLegacyAnchors([[mitt(0.5, 0.28, 0.12, 0.25, [0, -0.02, 0.062]), HAND_POSES.relaxed], [mitt(0.12, 0.05, 0.25, 0.1,
    [0, -0.014, 0.055]), HAND_POSES.flat_rest], [mitt(1.2, 0.45, 0.35, 1.1, [0, -0.026, 0.07]), HAND_POSES.tripod],
    [mitt(0.6, 0.2, 0.25, 0.2, [0, -0.03, 0.095]), HAND_POSES.key_home], [mitt(1.45, 0.4, 0.22, 1.08, [0, -0.024,
    0.058]), HAND_POSES.power_10], [mitt(0.9, 0.55, 0.3, 0.6, [0, -0.024, 0.062]), HAND_POSES.power_36], [mitt(0.25,
    0.1, 0.4, 0.3, [0, -0.016, 0.06]), at(HAND_POSES.book_hold, [0, -0.02, 0.066])], [mitt(0.1, 0.1, 0.6, 0.05, [0,
    -0.014, 0.06]), at(HAND_POSES.palm_open, [0, -0.014, 0.06])], [mitt(1.5, 0.45, 0.2, 1.15, [0, -0.025, 0.056]),
    HAND_POSES.power_16], 
# Gesture shapes.
[mitt(0.1, 0.08, 0.56, 0.06, [0, -0.014, 0.06]), at(HAND_POSES.palm_open, [0, -0.014, 0.06])], [mitt(0.2, 0.18, 0.48,
    0.14, [0, -0.016, 0.06]), free([2, 6, 6, 12], [16, 18, 9, 3], [18, 20, 11], [21, 20, 11, 2], [25, 18, 10, 5], 6, [0,
    -0.016, 0.06])], [mitt(1.52, 0.44, 0.18, 1.12, [0, -0.025, 0.056]), at(HAND_POSES.fist, [0, -0.025,
    0.056])], [mitt(1.05, 0.34, 0.24, 0.85, [0, -0.022, 0.072]), at(HAND_POSES.point, [0, -0.022, 0.072])], [mitt(0.18,
    0.14, 0.42, 0.15, [0, -0.016, 0.062]), free([2, 4, 6, 12], [14, 16, 8, 3], [16, 18, 10], [18, 18, 10, 2], [22, 16,
    9, 5], 5, [0, -0.016, 0.062])], [mitt(1.18, 0.42, 0.28, 0.52, [0, -0.024, 0.06]), free([12, 14, 12, 24], [44, 55,
    32], [50, 56, 34], [54, 55, 34], [55, 50, 30], 10, [0, -0.024, 0.06])], [mitt(0.12, 0.06, 0.46, 0.08, [0, -0.014,
    0.06]), free([0, 0, 4, 8], [7, 8, 4, 2], [8, 9, 5], [9, 9, 5, 1], [11, 9, 5, 3], 2, [0, -0.014, 0.06])], [mitt(0.42,
    0.26, 0.24, 0.34, [0, -0.018, 0.064]), free([8, 10, 10, 16], [26, 28, 13], [30, 30, 17], [34, 29, 18], [37, 27, 14],
    8, [0, -0.018, 0.064])], [mitt(0.32, 0.3, 0.32, 0.28, [0, -0.018, 0.06]), free([6, 10, 8, 14], [18, 22, 11, 2], [21,
    24, 13], [24, 24, 14, 1], [28, 22, 12, 3], 9, [0, -0.02, 0.06])], [mitt(0.24, 0.18, 0.34, 0.2, [0, -0.016, 0.06]),
    free([2, 4, 6, 12], [12, 14, 7, 2], [13, 15, 8], [15, 15, 8, 1], [18, 14, 7, 3], 4, [0, -0.0195,
    0.06])], [mitt(0.26, 0.22, 0.32, 0.22, [0, -0.016, 0.06]), free([3, 5, 6, 12], [13, 15, 8, 2], [14, 17, 9], [16, 17,
    9, 1], [19, 15, 8, 3], 5, [0, -0.0195, 0.06])], [mitt(0.46, 0.28, 0.26, 0.3, [0, -0.018, 0.062]), free([8, 9, 10,
    16], [28, 30, 14], [33, 32, 18], [37, 31, 20], [40, 28, 15], 9, [0, -0.02, 0.062])], [mitt(0.92, 0.54, 0.28, 0.64,
    [0, -0.024, 0.062]), HAND_POSES.power_36]])
