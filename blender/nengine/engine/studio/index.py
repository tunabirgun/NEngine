# SPDX-License-Identifier: MIT
# Translated from src/studio/index.js. Do not edit.
"""NEngine Studio Barrel

Exports the versioned `.studio.json` document override layer shared between
the native Studio host, the live 3D viewport, and the `nengine` CLI.
"""
from .document import (STUDIO_DOCUMENT_VERSION, createEmptyDocument, isEmptyDocument, validateStudioDocument,
    applyDocument)

__all__ = ["STUDIO_DOCUMENT_VERSION", "createEmptyDocument", "isEmptyDocument", "validateStudioDocument",
    "applyDocument"]


# SPDX-License-Identifier: MIT
from .document import loadStudioDocument, saveStudioDocument
__all__ += ["loadStudioDocument", "saveStudioDocument"]
