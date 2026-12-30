# SPDX-License-Identifier: GPL-3.0-or-later
"""Several ordinary ways of holding the same thing, as data and a few functions.

A way says which fingers close on the thing, where the hand has it, what the other hand does,
how often it goes to the mouth and for whom it suits. Places are for the left arm in the chest frame
(origin at the thoracic joint, +X left, +Y up, +Z ahead, metres of the 1.72 m figure); the right arm mirrors them.
A thing's own frame: +Y along it (up in a cup), +Z out of the palm, origin in its middle.
"""
from dataclasses import dataclass

import numpy as np

from ..engine.characters.hand_poses import HAND_POSES
from .grasp_profiles import fit_grasp
from .hand_holds import OUT, arm_for_grip, grip_frame, phone_arm
from .person_grip import close

EYES = (0., .553, .10)
UP = (0., 1., 0.)


# ---- closures: how the fingers lie on the thing -------------------------------------------------------------------------------
def _hook():
    """A ring on two hooked fingers: it hangs below them, the fingers go through it."""
    g = fit_grasp(15, diameter=.025, length=.05)
    return g.angles, grip_frame((.014, -.032, .158), (0, 0, -1), OUT), dict(active='12', palm=False)


def _wrapped():
    """A ring in its paper, between the thumb and two fingers."""
    g = fit_grasp(8, thickness=.034)
    return g.angles, grip_frame(np.array(g.center)+.046*OUT, OUT, (0, 0, 1)), dict(active='012', palm=False, wrap=False)


def _lid():
    """A cup from above: the finger tips around its lid."""
    g = fit_grasp(12, diameter=.082, length=.012)
    return g.angles, grip_frame(np.array(g.center)-.050*np.array((0, 0, -1.)), (0, 0, -1), OUT), dict(palm=False, wrap=False)


def _pinched():
    """A cigarette between thumb and forefinger."""
    g = fit_grasp(24, diameter=.0078)
    return g.angles, grip_frame(g.center, (.80, 0, .60), OUT), dict(active='01', palm=False, wrap=False)


def _under():
    """The flat hand below a cup."""
    return HAND_POSES.palm_open.joints, grip_frame((0, -.03, .070), OUT, (0, 0, 1)), dict(wrap=False, thumb=False)


def _end():
    """A phone on its side: one end between the fingers behind it and the thumb in front."""
    g = fit_grasp(22, thickness=.008)
    return g.angles, grip_frame(np.array(g.center)+.056*OUT, OUT, (0, 0, -1)), dict(active='0123', palm=False, wrap=False)


CLOSURES = {'phone:across': _end, 'simit:hook': _hook, 'simit:paper': _wrapped, 'cup:lid': _lid, 'cig:pinch': _pinched, 'cup:under': _under}


def fit_way(hand, kind, parts):
    """Close `hand` (a `PersonHand`) on the mesh `parts` of a thing in the manner `kind`."""
    angles, place, how = CLOSURES[kind]()
    place = place.copy()
    if hand.side == 'L':
        mir = np.diag((-1., 1., 1.))
        place[:3, :3], place[0, 3] = mir @ place[:3, :3] @ mir, -place[0, 3]
    return close(hand, np.array(angles, float), place, parts, **how)


# ---- ways ---------------------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Way:
    """One manner of holding. `at` None: the arm hangs and swings with the steps, only the fingers hold."""
    name: str
    grip: str
    at: tuple = None
    axis: tuple = UP
    normal: tuple = None                  # out of the palm; None lets the hand turn about a round thing
    fingers: tuple = (-.45, .10, .88)
    pole: tuple = (.30, -.92, -.25)       # where the elbow points
    look: tuple = None                    # a screen faces this point, and the head bends to it
    second: tuple = None                  # the other hand on the same thing: (grip, point, axis, normal) in the frame of the thing
    other: str = None                     # or a pose of the other arm, by name
    mouth: tuple = None                   # seconds between two sips or bites
    fits: str = 'walk stand sit'
    share: float = 1.
    room: tuple = (.02, .03, .02)         # how far people differ, aside, up and ahead


WAYS = dict(
    cup=(
        Way('chest', 'cup', (.03, .02, .27), fingers=(-.80, .10, .59), mouth=(12, 20), share=1.2),
        Way('low', 'cup', (.06, -.12, .25), fingers=(-.72, 0, .69), mouth=(20, 34), share=1.3),
        Way('aside', 'cup', (.16, -.05, .28), fingers=(-.38, .05, .92), mouth=(16, 28)),
        Way('two hands', 'cup', (.01, -.04, .27), fingers=(-.75, 0, .66), second=('cup:under', (0, -.055, 0), UP, None), mouth=(18, 30), fits='stand sit'),
        Way('elbow on the other arm', 'cup', (.07, .13, .27), fingers=(-.62, .30, .72), other='crossed_under', mouth=(14, 24), fits='stand'),
        Way('by the lid', 'cup:lid', fits='walk stand', share=1.1)),
    simit=(
        Way('chest', 'simit', (.03, .13, .27), (0, .8, -.6), (-.65, .35, .67), mouth=(5, 10)),
        Way('waist', 'simit', (.07, -.06, .26), (-.1, .75, -.65), (-.65, .30, .70), mouth=(9, 16)),
        Way('on two fingers', 'simit:hook', fits='walk stand'),
        Way('torn', 'simit', (.075, .02, .28), (0, .8, -.6), (-.50, .40, .77), other='piece', mouth=(6, 12)),
        Way('in its paper', 'simit:paper', (.04, .02, .28), (0, .90, -.43), (-.65, .30, .70), mouth=(8, 14))),
    phone=(
        Way('reading', 'phone', (.03, .28, .29), look=EYES),
        Way('low', 'phone', (.03, .02, .26), look=EYES, share=1.2),
        Way('typing', 'phone', (.02, .10, .28), look=EYES, other='types'),
        Way('across', 'phone:across', (0, .10, .29), (-1, 0, 0), look=EYES, second=('phone:across', (0, 0, 0), (0, -1, 0), (0, 0, 1)), fits='stand sit', share=.8),
        Way('at the side', 'phone', fits='walk stand', share=.7)),
    call=(
        Way('at the ear', 'phone', (.108, .505, .075), look=(0., .53, .055), axis=(0, .80, -.60), pole=(.62, -.76, .2), share=2.),
        Way('flat before the mouth', 'phone', (.035, .33, .25), look=(.0, .62, .19), axis=(-.15, .25, .95), pole=(.30, -.94, -.1))),
    cig=(
        Way('beside the leg', 'cig', fits='walk stand'),
        Way('at the waist', 'cig', (.14, -.08, .27), (.75, .55, .10), fingers=(-.30, .25, .92), pole=(.55, -.80, -.25)),
        Way('raised', 'cig', (.17, .17, .36), (.55, .65, -.20), fingers=(-.25, .50, .83), pole=(.70, -.70, -.2)),
        Way('between thumb and finger', 'cig:pinch', (.14, .02, .31), (.60, .55, .58), fingers=(-.55, .35, .76), pole=(.55, -.80, -.25), share=.7)),
    glass=(
        Way('by the rim', 'glass', (.10, .10, .42), fingers=(-.45, -.05, .88), pole=(.75, -.62, -.2)),
        Way('near', 'glass', (.05, .10, .37), fingers=(-.70, -.05, .71), pole=(.72, -.66, -.2)),
        Way('aside', 'glass', (.17, .10, .44), fingers=(-.20, -.05, .98), pole=(.75, -.62, -.2)),
        Way('kept up', 'glass', (.09, .20, .36), fingers=(-.60, .10, .79), pole=(.60, -.78, -.2), share=.6)),
    tray=(
        Way('at the shoulder', 'tray', (.300, .245, .270), fingers=(.35, .10, .93), pole=(.55, -.83, -.05), room=(.02, .02, .01)),
        Way('before the chest', 'tray', (.150, .030, .335), fingers=(-.25, .05, .97), pole=(.40, -.90, -.15), room=(.02, .02, .01)),
        Way('steadied', 'tray', (.140, .050, .335), fingers=(-.25, .05, .97), pole=(.40, -.90, -.15), second=('board', (-.150, .009, 0), (1, 0, 0), (0, -1, 0)), room=(.01, .02, .01))),
    strap=(
        Way('chest', 'strap', (.172, .052, .222)),
        Way('high', 'strap', (.164, .080, .215)),
        Way('low', 'strap', (.180, .025, .220))),
    rod=(
        Way('low, two hands', 'rod', (.078, -.209, .271), (.61, .75, .27), fingers=(-.35, -.05, .93), pole=(.61, -.61, -.51), second=('rod', (0, -.22, 0), UP, None), fits='stand sit', share=1.3),
        Way('high, two hands', 'rod', (.004, -.030, .502), (.70, .68, .21), fingers=(-.45, .20, .87), pole=(.55, -.81, -.20), second=('rod', (0, -.24, 0), UP, None), fits='stand sit'),
        Way('one hand, butt under the forearm', 'rod', (.235, -.050, .300), (-.10, .63, .77), (-.99, .04, -.16), fingers=(-.13, -.78, .61), pole=(.22, -.90, -.38), fits='stand sit')),
    bag=(
        Way('handles in the hanging hand', 'hook', fits='walk stand', share=1.5),
        Way('handles before the body', 'hook', (-.010, -.025, .289), (-.37, .79, -.48), fingers=(-.75, .05, .66), pole=(.31, -.92, -.25), share=.7),
        Way('held low by both hands', 'hook', (.030, -.330, .190), (1, 0, 0), fingers=(-.45, -.80, .40), pole=(.45, -.75, -.48), second=('hook', (-.09, 0, 0), UP, None), fits='stand', share=.8)),
)


def ways(thing, where='stand'): return tuple(w for w in WAYS[thing] if where in w.fits)


def choose(thing, seed, where='stand', near=()):
    """A way for this person: by the seed, and not one that somebody `near` has already."""
    r = np.random.default_rng([abs(int(seed)), 1277])
    all_ = ways(thing, where)
    free = [w for w in all_ if w.name not in near] or all_
    p = np.array([w.share for w in free])
    return free[int(r.choice(len(free), p=p/p.sum()))]


def shift(way, seed):
    """Nobody has it at exactly the same height and distance."""
    return np.random.default_rng([abs(int(seed)), 1278]).uniform(-1, 1, 3)*way.room


def arm(way, grip, moved=(0, 0, 0)):
    """Vector of the left arm that has the thing there: wrist, finger direction, back of the hand, elbow side, 21 joints."""
    at = np.asarray(way.at, float)+moved
    if way.look is not None:
        return phone_arm(grip, at, way.look, up=way.axis, pole=way.pole)
    return arm_for_grip(grip, at, way.axis, way.normal, fingers=way.fingers, pole=way.pole)


def goes(way, seed, first, last, busy=()):
    """Seconds at which it goes to the mouth between `first` and `last`, never during `busy` = [(from, to)]."""
    if way.mouth is None:
        return []
    r = np.random.default_rng([abs(int(seed)), 1279])
    out, t = [], first+r.uniform(.2, 1.)*way.mouth[0]
    while t < last-4:
        over = next((b for a, b in sorted(busy) if a < t+3.8 and b > t-.6), None)
        if over is not None:
            t = over+.7
            continue
        out.append(float(t))
        t += r.uniform(*way.mouth)
    return out
