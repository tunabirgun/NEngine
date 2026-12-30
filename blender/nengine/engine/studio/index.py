# SPDX-License-Identifier: MIT
# Translated from src/studio/index.js. Do not edit.
"""Scene override documents

Exports the versioned `.studio.json` document format for scene edits, capture and validation.
"""
from .document import (STUDIO_DOCUMENT_VERSION, createEmptyDocument, isEmptyDocument, validateStudioDocument,
    applyDocument)

__all__ = ["STUDIO_DOCUMENT_VERSION", "createEmptyDocument", "isEmptyDocument", "validateStudioDocument",
    "applyDocument"]


# SPDX-License-Identifier: MIT
from .document import loadStudioDocument, saveStudioDocument
__all__ += ["loadStudioDocument", "saveStudioDocument"]
