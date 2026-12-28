# SPDX-License-Identifier: MIT
# Translated from src/characters/desk_activities.js. Do not edit.
"""NEngine Desk, Reading, Writing, Typing, Phone, Tablet & Pointing Activity Controllers

Unified barrel for all five articulated-hand everyday activity choreography controllers,
verified across figure heights (1.55 / 1.72 / 1.89 m) with clean degradation for default
mitt hands and zero `auditMotionEnvelope` everyday-tier violations.
"""
from ..js import freeze_data, merge
from .activity_kit import (ACTIVITY_HAND_POSES, evalHeadEarFrame, enforceSkullClearance, padWorldOf, padStageOf,
    shapePadOffsetStage, applyGazeToward, applyReachLean, applyDeskBreath, applyStandingSway)

from .writing import (planHandwriting, poseHandwrite, applyHandwrite, WRITING_ACTIVITY_CATALOG)

from .typing import (planTyping, poseTyping, applyTyping, TYPING_ACTIVITY_CATALOG)

from .phone import (planPhoneUse, posePhone, applyPhone, planTabletUse, poseTablet, applyTablet, PHONE_ACTIVITY_CATALOG)

from .reading import (planReading, poseRead, applyRead, READING_ACTIVITY_CATALOG)

from .pointing import (planMouseUse, poseMouse, applyMouse, planTrackpad, poseTrackpad, applyTrackpad, planPressControl,
    posePressControl, applyPressControl, POINTING_ACTIVITY_CATALOG)

from .writing import WRITING_ACTIVITY_CATALOG
from .typing import TYPING_ACTIVITY_CATALOG
from .phone import PHONE_ACTIVITY_CATALOG
from .reading import READING_ACTIVITY_CATALOG
from .pointing import POINTING_ACTIVITY_CATALOG

DESK_ACTIVITY_CATALOG = freeze_data(merge(WRITING_ACTIVITY_CATALOG, TYPING_ACTIVITY_CATALOG, PHONE_ACTIVITY_CATALOG,
    READING_ACTIVITY_CATALOG, POINTING_ACTIVITY_CATALOG))
