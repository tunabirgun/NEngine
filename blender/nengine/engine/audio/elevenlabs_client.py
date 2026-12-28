# SPDX-License-Identifier: MIT
# Translated from src/audio/elevenlabs_client.js. Do not edit.
"""Language codes accepted by the client: ISO 639-1 or 639-3, with an optional region."""
from ..js import Regex
LANGUAGE_CODE_RE = Regex("^[a-z]{2,3}(?:-[A-Z]{2})?$")
