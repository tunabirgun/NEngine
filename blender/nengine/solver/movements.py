# SPDX-License-Identifier: MIT
"""Overlapping movement labels for native activities and capture titles."""
from functools import lru_cache
import re

# An action can match several filters, for example walking in a crouch.
MOVEMENTS = {
    'Walking': r'walk(?:s|ing|ed)?|stroll\w*|march\w*|pace|creeping|limp\w*|strid\w*',
    'Running': r'run(?:s|ning)?|jog\w*|sprint\w*|dash\w*',
    'Climbing': r'climb\w*|ladder\w*|stair\w*|upstairs|downstairs',
    'Crouching': r'crouch\w*|squat\w*|duck(?:s|ing|ed)?',
    'Sitting': r'sit(?:s|ting)?|sat|seated|stool\w*|chair\w*',
    'Standing up': r'stand(?:s|ing)? up|get(?:s|ting)? up|rise|rising|stand from',
    'Kneeling': r'kneel\w*|knelt|on (?:one |both )?knees?',
    'Crawling': r'crawl\w*|on all fours',
    'Jumping': r'jump\w*|leap\w*|hop(?:s|ping)?|skipping|vault\w*',
    'Turning': r'turn\w*|pivot\w*|spin\w*',
    'Reaching': r'reach\w*|pick(?:s|ing)? up|grab\w*|grasp\w*',
    'Carrying': r'carry\w*|carried|suitcase\w*|lift\w*|haul\w*',
}
_PATTERNS = {label: re.compile(r'\b(?:'+expr+r')\b', re.I) for label, expr in MOVEMENTS.items()}


@lru_cache(maxsize=4096)
def labels(title):
    text = title.replace('_', ' ')
    return ' '.join(k for k, pattern in _PATTERNS.items() if pattern.search(text))
