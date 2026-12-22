/**
 * NEngine Desk, Reading, Writing, Typing, Phone, Tablet & Pointing Activity Controllers
 *
 * Unified barrel for all five articulated-hand everyday activity choreography controllers,
 * verified across figure heights (1.55 / 1.72 / 1.89 m) with clean degradation for default
 * mitt hands and zero `auditMotionEnvelope` everyday-tier violations.
 */

export {
  ACTIVITY_HAND_POSES,
  evalHeadEarFrame,
  enforceSkullClearance,
  padWorldOf,
  padStageOf,
  shapePadOffsetStage,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
  applyStandingSway,
} from './activity_kit.js';

export {
  planHandwriting,
  poseHandwrite,
  applyHandwrite,
  WRITING_ACTIVITY_CATALOG,
} from './writing.js';

export {
  planTyping,
  poseTyping,
  applyTyping,
  TYPING_ACTIVITY_CATALOG,
} from './typing.js';

export {
  planPhoneUse,
  posePhone,
  applyPhone,
  planTabletUse,
  poseTablet,
  applyTablet,
  PHONE_ACTIVITY_CATALOG,
} from './phone.js';

export {
  planReading,
  poseRead,
  applyRead,
  READING_ACTIVITY_CATALOG,
} from './reading.js';

export {
  planMouseUse,
  poseMouse,
  applyMouse,
  planTrackpad,
  poseTrackpad,
  applyTrackpad,
  planPressControl,
  posePressControl,
  applyPressControl,
  POINTING_ACTIVITY_CATALOG,
} from './pointing.js';

import { WRITING_ACTIVITY_CATALOG } from './writing.js';
import { TYPING_ACTIVITY_CATALOG } from './typing.js';
import { PHONE_ACTIVITY_CATALOG } from './phone.js';
import { READING_ACTIVITY_CATALOG } from './reading.js';
import { POINTING_ACTIVITY_CATALOG } from './pointing.js';

export const DESK_ACTIVITY_CATALOG = Object.freeze({
  ...WRITING_ACTIVITY_CATALOG,
  ...TYPING_ACTIVITY_CATALOG,
  ...PHONE_ACTIVITY_CATALOG,
  ...READING_ACTIVITY_CATALOG,
  ...POINTING_ACTIVITY_CATALOG,
});
