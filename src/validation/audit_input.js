/**
 * NEngine Common Audit Input
 *
 * Reads the shared input form `{ root, figures, camera, width, height, evalFrame, start, end, frames, fps, loop }`
 * for validation checks: normalises `figures` to `{ name: figure }`, builds a `view` via `createView()`, resolves
 * the frame list, validates required fields, and provides `pose(frame)` which applies returned poses, guards
 * against a switched-off stage, and refreshes world matrices and the view.
 */

import { createView } from '../core/camera.js';
import { poseFigures } from './motion_envelope.js';

const isFigure = (x) => Boolean(x && typeof x === 'object' && typeof x.applyPose === 'function');

/** Whether `o` and every ancestor up to the scene root are visible. */
export function isStageShown(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function normalizeFigures(raw, name) {
  if (raw == null) return {};
  if (isFigure(raw)) return { [raw.name || 'figure']: raw };
  if (Array.isArray(raw)) {
    const out = {};
    for (const f of raw) {
      if (!f || typeof f !== 'object') throw new RangeError(`${name}: every entry in figures must be a figure`);
      const key = f.name || 'figure';
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new RangeError(`${name}: two figures share the name "${key}"`);
      }
      out[key] = f;
    }
    return out;
  }
  if (typeof raw === 'object') {
    const out = {};
    for (const [k, f] of Object.entries(raw)) {
      if (!f || typeof f !== 'object') throw new RangeError(`${name}: figures.${k} is missing`);
      out[k] = f;
    }
    return out;
  }
  throw new RangeError(`${name}: figures must be a figure, a list of figures, or a { name: figure } map`);
}

/**
 * Normalises common audit input and verifies every field named in `needs`.
 * Missing required fields throw a `RangeError` naming both check and field.
 */
export function readAuditInput(input, { name = 'audit', needs = [], allowHiddenRoot = false } = {}) {
  if (!input || typeof input !== 'object') throw new RangeError(`${name}: expected an input object`);
  const {
    root = null,
    figures = null,
    camera = null,
    width = null,
    height = null,
    evalFrame = null,
    start = 0,
    end = null,
    frames = null,
    fps = 60,
    loop = false,
  } = input;

  if (!(fps > 0)) throw new RangeError(`${name}: fps must be positive`);
  if (evalFrame != null && typeof evalFrame !== 'function') {
    throw new RangeError(`${name}: evalFrame must be a function`);
  }

  const figureMap = normalizeFigures(figures, name);
  const figureList = Object.values(figureMap);

  let frameList = [];
  if (frames != null) {
    if (!Array.isArray(frames) || !frames.every(Number.isFinite)) {
      throw new RangeError(`${name}: frames must be a list of frame numbers`);
    }
    frameList = [...frames];
  } else if (end != null) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new RangeError(`${name}: start and end must be finite numbers`);
    }
    for (let f = start; f < end; f++) frameList.push(f);
  }

  let view = null;
  if (camera != null) {
    if (!(width > 0)) throw new RangeError(`${name}: width is required with camera`);
    if (!(height > 0)) throw new RangeError(`${name}: height is required with camera`);
    view = createView(camera, width, height);
  }

  for (const field of needs) {
    if (field === 'root') {
      if (!root || typeof root.updateMatrixWorld !== 'function') {
        throw new RangeError(`${name}: root is required`);
      }
    } else if (field === 'figures') {
      if (!figureList.length) throw new RangeError(`${name}: figures is required`);
    } else if (field === 'camera' || field === 'view') {
      if (!view) throw new RangeError(`${name}: ${field} is required`);
    } else if (field === 'width') {
      if (!(width > 0)) throw new RangeError(`${name}: width is required`);
    } else if (field === 'height') {
      if (!(height > 0)) throw new RangeError(`${name}: height is required`);
    } else if (field === 'evalFrame') {
      if (typeof evalFrame !== 'function') throw new RangeError(`${name}: evalFrame is required`);
    } else if (field === 'frames') {
      if (!frameList.length) throw new RangeError(`${name}: frames is required`);
    } else if (field === 'end') {
      if (!(end > start)) throw new RangeError(`${name}: end must be greater than start`);
    } else if (input[field] == null) {
      throw new RangeError(`${name}: ${field} is required`);
    }
  }

  function pose(frame) {
    if (evalFrame) {
      const returned = evalFrame(frame);
      if (figureList.length && returned !== undefined) poseFigures(figureList, returned);
    }
    if (root) {
      if (!allowHiddenRoot && !isStageShown(root)) {
        throw new RangeError(`${name}: the stage is switched off; pose it through director.evaluate(frame)`);
      }
      root.updateMatrixWorld(true);
    }
    if (view) view.update();
  }

  return {
    root,
    figures: figureMap,
    view,
    evalFrame,
    start,
    end,
    frames: frameList,
    fps,
    loop: Boolean(loop),
    pose,
  };
}
