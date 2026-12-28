/**
 * Scene override documents
 *
 * Exports the versioned `.studio.json` document format for scene edits, capture and validation.
 */

export {
  STUDIO_DOCUMENT_VERSION,
  createEmptyDocument,
  isEmptyDocument,
  validateStudioDocument,
  loadStudioDocument,
  saveStudioDocument,
  applyDocument,
} from './document.js';
