# SPDX-License-Identifier: GPL-3.0-or-later
"""Dress a solver walk for native Take playback."""
from ..options.engine_figure import create_dressed_figure, walk_to_engine_act
from .take import Take


def acting_take(plan, *, title='Performance', clear_arms=True, **appearance):
    """Create a Take from an ActingWalk. Appearance goes to create_dressed_figure.

    The dressed rig rescales arm reach. Check contacts on the final costume,
    especially when automatic sleeve clearance is enabled.
    """
    figure, _, root = create_dressed_figure(**appearance)
    act = walk_to_engine_act(figure, plan, fps=plan.fps, settle_extra=0.,
                             clear_arms=clear_arms)
    return Take(root, act.play, plan.end/plan.fps, title)
