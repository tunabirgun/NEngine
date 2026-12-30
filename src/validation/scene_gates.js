/**
 * NEngine Scene Gates Runner (`auditScene`, `SCENE_GATES`)
 *
 * One entry point that runs every applicable gate on a scene and states of every gate in the list
 * whether it is `clean`, `found`, `not needed` (with `why`), or `blind` (applied, could not look).
 * A blind gate always fails the report (`GATE_BLIND`).
 *
 * Outcome buckets follow the 4-state reporting model of axe-core (`clean` / `found` / `blind` /
 * `not needed`); single-pass frame walkers follow the visitor hook shape (`watch(input) -> { frame,
 * report }`) used by ESLint so cloth-reading gates can share one dressed walk and bone-reading
 * gates run inside `restClothes()`.
 *
 * Pure JS, browser-safe (no `node:*` imports).
 */

import { createProjector } from '../core/camera.js';
import { auditArmPosture } from '../characters/arm_posture.js';
import { assertClothesDraped, restClothes } from '../characters/clothing.js';
import { auditAppearances } from './appearance_audit.js';
import { isStageShown, readAuditInput } from './audit_input.js';
import { bodiesGate } from './body_gate.js';
import { auditCollisions, snapshotCollisionState } from './collision_gates.js';
import { CONNECTION_TOLERANCE, auditConnections } from './connection_audit.js';
import { auditWornFootwear } from './footwear_audit.js';
import { auditHair } from './hair_audit.js';
import { auditLife } from './life_audit.js';
import { LIGHTING_LIMITS, auditLighting } from './lighting_audit.js';
import { auditMirrors } from './mirror_audit.js';
import { auditHandFlips } from './motion_continuity.js';
import { auditMotionEnvelope, createMotionEnvelopeProbe } from './motion_envelope.js';
import { auditGullies, auditKerbs, auditPaving } from './paving_audit.js';
import { auditPhysicalBorders } from './physical_borders.js';
import { auditPhysicalPlausibility } from './physical_plausibility.js';
import { auditManifolds, auditSeekParity, auditTransforms } from './physics_audit.js';
import { withChecked } from './proof.js';
import { SIGHT_CROSSING_LIMITS, auditSightCrossings } from './sight_crossing_audit.js';
import { auditSignsSeen } from './sign_audit.js';
import { auditFrameSpatial, auditSceneSpatial } from './spatial_audit.js';
import { auditStreetscape } from './streetscape_audit.js';
import { supportTransferGate } from './support_transfers.js';
import { auditStrapClearance, watchStraps } from './strap_clearance.js';
import { createSurfaceClearanceProbe } from './surface_clearance.js';
import { auditDarts, auditTalk, recordTalk } from './talk_audit.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const round = (v, digits = 2) => Number(v.toFixed(digits));
const WILDCARD_RE = /[*?]/;
const BLIND_CODES = new Set(['NOTHING_CHECKED', 'NOTHING_TESTED', 'ZERO_MOTION_COVERAGE', 'INCOMPLETE_RUN']);
const MOTION_MIN_SAMPLES = 7;

const KNOWN_INPUT_KEYS = new Set([
  'root', 'scene', 'figures', 'camera', 'width', 'height', 'view',
  'evalFrame', 'evaluate', 'start', 'end', 'frames', 'fps', 'loop', 'still',
  'director', 'talk', 'life', 'captions', 'interactions', 'supportTransfers', 'surfacePairs',
  'bodyAccepts', 'bodyStage', 'pool', 'watch', 'ground',
]);
const KNOWN_OPTION_KEYS = new Set(['gates', 'expect', 'exceptions']);

// Explicit short-circuit defect codes that legitimately justify a specific count being 0
// (e.g. a mirror/sign facing away casts 0 rays and reports TURNED_AWAY).
const ZERO_EXCUSED_BY_CODE = Object.freeze({
  rays: new Set(['TURNED_AWAY']),
});

// ── Scene Tag & Figure Discovery ─────────────────────────────────────────────

function isWithinAny(obj, roots) {
  for (let p = obj; p; p = p.parent) if (roots.has(p)) return true;
  return false;
}

/** Collects `userData.figure` objects under `root` (hidden or shown), refusing duplicate names. */
function discoverFigures(root) {
  const seen = new Set();
  const out = {};
  root.traverse((o) => {
    const fig = o.userData?.figure;
    if (!fig || typeof fig !== 'object' || seen.has(fig)) return;
    seen.add(fig);
    const key = fig.name || 'figure';
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      throw new RangeError(`auditScene: two figures share the name "${key}"`);
    }
    out[key] = fig;
  });
  return out;
}

/**
 * Scans the entire scene tree (hidden or not) once so every gate's `applies()` knows what the
 * scene contains without skipping hidden branches.
 */
function scanScene(root, activeFigures) {
  const tags = {
    props: [],
    keyProps: 0,
    surfaces: 0,
    furniture: 0,
    hardWalls: 0,
    borders: 0,
    enclosures: 0,
    exclusionZones: 0,
    corridors: 0,
    doors: 0,
    focals: 0,
    heads: 0,
    physicsBodies: 0,
    lines: 0,
    pavings: 0,
    kerbs: 0,
    gullies: 0,
    signTexts: 0,
    signFields: 0,
    mountable: 0,
    streetLines: 0,
    patches: 0,
    mirrors: 0,
    emitters: 0,
    solids: 0,
    meshes: 0,
    objects: 0,
  };

  const figureRoots = new Set(activeFigures.map((f) => f.root).filter(Boolean));
  const figureByRoot = new Map(activeFigures.map((f) => [f.root, f.name]));
  const figureNames = new Set(activeFigures.map((f) => f.name));
  const bakedFigures = new Set();

  root.traverse((o) => {
    tags.objects++;
    const ud = o.userData;
    if (o.isMesh) {
      tags.meshes++;
      if (!ud?.nxOpen) tags.solids++;
      if (ud?.nxBaked || ud?.nxBatched) {
        for (let p = o; p; p = p.parent) {
          if (figureByRoot.has(p)) bakedFigures.add(figureByRoot.get(p));
        }
        if (Array.isArray(ud.nxSourceOwners)) {
          for (const owner of ud.nxSourceOwners) {
            for (let p = owner; p; p = p.parent) {
              if (figureByRoot.has(p)) bakedFigures.add(figureByRoot.get(p));
            }
          }
        }
        const shells = o.geometry?.userData?.nxShells;
        if (Array.isArray(shells)) {
          for (const sh of shells) {
            if (Array.isArray(sh?.ancestorNames)) {
              for (const anc of sh.ancestorNames) {
                if (figureNames.has(anc)) bakedFigures.add(anc);
              }
            }
          }
        }
      }
    }
    if (!ud) return;
    const nx = ud.nx;
    if (nx) {
      if (nx.prop) {
        tags.props.push({ obj: o, tag: nx.prop, underFigure: isWithinAny(o, figureRoots) });
        if (nx.prop.key) tags.keyProps++;
      }
      if (nx.surfaces) tags.surfaces += nx.surfaces.length;
      if (nx.furniture) tags.furniture++;
      if (nx.walls) {
        for (const w of nx.walls) if (w.hard !== false) tags.hardWalls++;
      }
      if (nx.borders) tags.borders += nx.borders.length;
      if (nx.enclosures) tags.enclosures += nx.enclosures.length;
      if (nx.exclusionZones) tags.exclusionZones += nx.exclusionZones.length;
      if (nx.corridors) tags.corridors += nx.corridors.length;
      if (nx.doors) tags.doors += nx.doors.length;
      if (nx.focal) tags.focals++;
      if (nx.head) tags.heads++;
      if (nx.physics || nx.anchors) tags.physicsBodies++;
      if (nx.sign) {
        if (nx.sign.text) tags.signTexts++;
        if (nx.sign.fields?.length) tags.signFields++;
        if (['screwed', 'bracket', 'hung', 'strung'].includes(nx.sign.mount)) tags.mountable++;
      }
      if (nx.streetlamp && ['screwed', 'bracket', 'hung', 'strung'].includes(nx.streetlamp.mount)) {
        tags.mountable++;
      }
    }
    if (ud.nxLines?.length) tags.lines += ud.nxLines.length;
    if (ud.nxPaving) tags.pavings++;
    if (ud.nxKerb) tags.kerbs++;
    if (ud.nxGully) tags.gullies++;
    if (ud.nxLine) tags.streetLines++;
    if (ud.nxPatches?.length) tags.patches += ud.nxPatches.length;
    if (ud.nxMirror) tags.mirrors++;
    if (Array.isArray(ud.emitters) && ud.emitters.length) tags.emitters += ud.emitters.length;
  });

  return { tags, bakedFigures };
}

function meshHasVisibleMaterial(mesh) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => m && m.visible !== false && !(m.transparent && (m.opacity ?? 1) <= 0));
}

function hasAnyShownMesh(root) {
  let found = false;
  const walk = (o) => {
    if (found || !o.visible) return;
    if (o.isMesh && meshHasVisibleMaterial(o)) {
      found = true;
      return;
    }
    for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
  };
  walk(root);
  return found;
}

function hasSweepableStep(frames, fps) {
  if (frames.length < 2) return false;
  const maxSpan = 0.1 * fps + 1e-9;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i] - frames[i - 1] <= maxSpan) return true;
  }
  return false;
}

function splitContiguousRuns(frames) {
  if (!frames.length) return [];
  const runs = [];
  let start = frames[0];
  let prev = frames[0];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i] === prev + 1) prev = frames[i];
    else {
      runs.push([start, prev]);
      start = prev = frames[i];
    }
  }
  runs.push([start, prev]);
  return runs;
}

function isContiguousUnit(frames) {
  if (frames.length <= 1) return true;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i] !== frames[i - 1] + 1) return false;
  }
  return true;
}

function spreadSamples(frames, maxCount) {
  if (frames.length <= maxCount) return frames.slice();
  const out = [];
  const last = frames.length - 1;
  for (let i = 0; i < maxCount; i++) {
    const f = frames[Math.floor((i * last) / (maxCount - 1))];
    if (out[out.length - 1] !== f) out.push(f);
  }
  return out;
}

// ── Loop Wrapping Helper (for gates without native `loop`: motion, arms) ────

function rewriteWrappedMessage(message, start, n, fold) {
  if (typeof message !== 'string' || !message) return message;
  const upper = start + n;
  let wrapped = false;
  let out = message.replace(/\bfrom frame (\d+) to (\d+)\b/g, (m, aStr, bStr) => {
    const a = Number(aStr);
    const b = Number(bStr);
    if (a >= upper || b >= upper) {
      wrapped = true;
      return `from frame ${fold(a)} to ${fold(b)}`;
    }
    return m;
  });
  out = out.replace(/\bat frame (\d+)\b/g, (m, aStr) => {
    const a = Number(aStr);
    if (a >= upper) {
      wrapped = true;
      return `at frame ${fold(a)}`;
    }
    return m;
  });
  return wrapped && !/loop join/i.test(out) ? `${out} (across loop join)` : out;
}

function wrapLoopFindings(findings, start, n) {
  // Drop sub-runs duplicated by the half-second wrap window before folding frames back into [start, start + n).
  const kept = [];
  for (let i = 0; i < findings.length; i++) {
    const a = findings[i];
    const aStart = a.frame ?? a.startFrame ?? null;
    const aEnd = a.until ?? a.endFrame ?? aStart;
    if (!Number.isFinite(aStart)) {
      kept.push(a);
      continue;
    }
    let shadowed = false;
    for (let j = 0; j < findings.length; j++) {
      if (i === j) continue;
      const b = findings[j];
      if (
        b.code !== a.code ||
        (b.id ?? '') !== (a.id ?? '') ||
        (b.figure ?? '') !== (a.figure ?? '') ||
        (b.side ?? '') !== (a.side ?? '')
      ) {
        continue;
      }
      const bStart = b.frame ?? b.startFrame ?? null;
      const bEnd = b.until ?? b.endFrame ?? bStart;
      if (!Number.isFinite(bStart)) continue;
      for (const shift of [n, -n]) {
        const s0 = aStart + shift;
        const s1 = aEnd + shift;
        if (s0 >= bStart && s1 <= bEnd) {
          const sameLen = s1 - s0 === bEnd - bStart;
          if (!sameLen || shift === -n) {
            shadowed = true;
            break;
          }
        }
      }
      if (shadowed) break;
    }
    if (!shadowed) kept.push(a);
  }

  const fold = (f) => (Number.isFinite(f) ? start + ((((f - start) % n) + n) % n) : f);
  const seen = new Set();
  const out = [];
  for (const raw of kept) {
    const copy = { ...raw };
    if (Number.isFinite(copy.frame)) copy.frame = fold(copy.frame);
    if (Number.isFinite(copy.until)) copy.until = fold(copy.until);
    if (Number.isFinite(copy.startFrame)) copy.startFrame = fold(copy.startFrame);
    if (Number.isFinite(copy.endFrame)) copy.endFrame = fold(copy.endFrame);
    if (typeof copy.message === 'string') {
      copy.message = rewriteWrappedMessage(copy.message, start, n, fold);
    }
    const key = `${copy.code}|${copy.id ?? ''}|${copy.figure ?? ''}|${copy.side ?? ''}|${copy.frame ?? ''}|${copy.until ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(copy);
  }
  return out;
}

// ── Finding Normalization & Human-Readable Messages ──────────────────────────

const MOTION_UNITS = Object.freeze({
  SPEED: 'm/s',
  ACCEL: 'm/s²',
  RATE: 'deg/s',
  JUMP: 'm/s²',
});

function motionUnitOf(code) {
  if (/SPEED$/.test(code)) return MOTION_UNITS.SPEED;
  if (/(?:ARM|ELBOW|TRUNK|HEAD|FOREARM|FINGER|THUMB|PALM).*ACCEL$/.test(code)) return 'deg/s²';
  if (/ACCEL$/.test(code)) return MOTION_UNITS.ACCEL;
  if (/RATE$/.test(code)) return MOTION_UNITS.RATE;
  if (/(?:ARM|HEAD|TRUNK).*JUMP$/.test(code)) return 'deg/s²';
  if (/JUMP$/.test(code)) return MOTION_UNITS.JUMP;
  return '';
}

function fmtNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return String(v);
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 10) return v.toFixed(2);
  return v.toFixed(3).replace(/\.?0+$/, '');
}

const FIX_ACTIONS = Object.freeze({
  setLumens: (f) => Number.isFinite(f.lumens) && `set lumens to ${fmtNum(f.lumens)} lm`,
  setKelvin: (f) => Number.isFinite(f.kelvin) && `set colour temperature to ${Math.round(f.kelvin)} K`,
  setIntensity: (f) => Number.isFinite(f.intensity) && `set light intensity to ${fmtNum(f.intensity)}`,
  setModulation: (f) => Number.isFinite(f.modulation) && `lower flicker modulation to ${fmtNum(f.modulation)}`,
  setPosition: (f) => Array.isArray(f.position) && `move to (${f.position.map(fmtNum).join(', ')})`,
  shift: (f) => Array.isArray(f.delta) && `shift by (${f.delta.map(fmtNum).join(', ')}) m`,
  separate: (f) => Array.isArray(f.world) && `separate by (${f.world.map(fmtNum).join(', ')}) m`,
  moveTo: (f) => `reposition ${f.id || 'object'} cleanly onto its support`,
  reposition: (f) => `reposition ${f.id || 'object'} cleanly onto its support`,
  placeOnSurface: (f) => `reposition ${f.id || 'object'} cleanly onto its support`,
  move_frame: () => 'move the anchor frame onto the object surface',
  clearCorridor: (f) => Number.isFinite(f.by) && `move ${f.id || 'blocker'} clear by ${fmtNum(f.by)} m`,
  clearSwing: (f) => Number.isFinite(f.by) && `move ${f.id || 'blocker'} clear by ${fmtNum(f.by)} m`,
  pinTransform: (f) => `keep ${f.id || 'object'} stationary while resting`,
});

function formatSuggestedFix(fix) {
  if (!fix) return '';
  if (typeof fix === 'string') return fix.trim();
  if (typeof fix !== 'object') return '';
  if (typeof fix.hint === 'string' && fix.hint.trim()) return fix.hint.trim();
  if (typeof fix.use === 'string' && fix.use.trim()) return `use ${fix.use.trim()}`;
  const action = fix.action;
  if (!action) return '';
  const mapped = FIX_ACTIONS[action]?.(fix);
  return mapped || action.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
}

const ADVICE_BY_GATE = Object.freeze({
  motion: 'smooth the pose curve or extend the move duration',
  hands: 'blend hand grip and wrist orientation smoothly across frames',
  arms: 'lower the elbow or reduce upper-arm swing (or add a named gateException if intentional)',
  talk: 'add listener reaction or adjust speaker gesture timing',
  life: 'keep subtle idle breath/shift motion active across the span',
  appearances: 'move, fade, or hide parts only outside camera view or behind cover',
  crossings: 'separate the overlapping limbs in camera view or shorten the pass under 0.25 s',
  hair: 'keep hair and beard clear of head, collar, hat, and hands',
  footwear: 'seat the shoe sole flush on the ground and inside the trouser hem',
  spatial: 'place the object inside the support surface margin (or use placePropSafely)',
  borders: 'pull the object clear of the wall or border plane',
  plausibility: 'adjust dimensions, mass, or stability to stay within physical limits',
  frame: 'clear the sightline to the focal target or keep the caption strip clear',
  collisions: 'separate the colliding prop and furniture solids',
  solids: 'close open boundary edges or flip inverted triangle winding',
  transforms: 'fix the non-finite transform or degenerate scale on the object',
  connections: 'attach both line ends to their fixings within 1.5 mm',
  paving: 'keep stone scale, repair cause, slope, and era within paving limits',
  kerbs: 'close missing kerbstone gaps or fix kerb height over the road',
  gullies: 'seat the grate flush with its paving opening and slot limit',
  streetscape: 'mount the sign fixing against a solid wall with legible contrast',
  lighting: 'keep emitter flux, colour temperature, and flicker within source range',
  signs: 'keep the sign lettering uncovered in camera view',
  mirrors: 'clear the line of sight into and out of the mirror glass',
  purity: 'make world.update(frame) depend only on the requested frame, never previous calls',
});
const defaultAdvice = (gateName, code) =>
  ADVICE_BY_GATE[gateName] || (code === 'GATE_BLIND' ? 'ensure the gate checks at least one item and reports valid counts' : '');

function resolveFindingId(raw, gateName) {
  if (typeof raw.id === 'string' && raw.id) return raw.id;
  if (Array.isArray(raw.ids) && raw.ids.length) return raw.ids.join(', ');
  if (raw.figure) return raw.side ? `${raw.figure}.${raw.side}` : String(raw.figure);
  if (raw.who) return raw.limb ? `${raw.who}.${raw.limb}` : String(raw.who);
  if (raw.name) return raw.part ? `${raw.name}.${raw.part}` : String(raw.name);
  if (typeof raw.part === 'string' && raw.part) return raw.part;
  if (typeof raw.mesh === 'string' && raw.mesh) return raw.mesh;
  if (typeof raw.object === 'string' && raw.object) return raw.object;
  return gateName;
}

const MEASURED_KEYS = [
  'measured', 'value', 'depth', 'gap', 'lumens', 'kelvin', 'frequency', 'correlation',
  'lux', 'chroma', 'lightness', 'distance', 'renderedLumens', 'redraws', 'share', 'step',
];
const REQUIRED_KEYS = ['required', 'limit', 'range', 'bound', 'expected', 'band', 'minDistance', 'declaredLumens'];
const DEFAULT_REQUIRED_BY_CODE = Object.freeze({
  FLICKER_DECOUPLED: LIGHTING_LIMITS.coupling,
  SHADOW_CACHE_UNSTABLE: 0,
  SIGHT_CROSSING: SIGHT_CROSSING_LIMITS.seconds.value,
  LINE_END_LOOSE: CONNECTION_TOLERANCE,
  FIXING_UNSUPPORTED: CONNECTION_TOLERANCE,
  HUNG_LOOSE: CONNECTION_TOLERANCE,
});

function extractMeasuredAndRequired(raw, code) {
  let measured = code === 'SIGHT_CROSSING' && Number.isFinite(raw.seconds) ? raw.seconds : null;
  if (measured === null) {
    for (const k of MEASURED_KEYS) {
      if (raw[k] !== undefined) { measured = raw[k]; break; }
    }
  }

  let required = null;
  for (const k of REQUIRED_KEYS) {
    if (raw[k] !== undefined) { required = raw[k]; break; }
  }
  if (required === null && Object.prototype.hasOwnProperty.call(DEFAULT_REQUIRED_BY_CODE, code)) {
    required = DEFAULT_REQUIRED_BY_CODE[code];
  }
  return { measured, required };
}

function normalizeFindings(gateName, report, fps) {
  if (!report || typeof report !== 'object') return [];
  const rawList = Array.isArray(report.violations)
    ? [...report.violations]
    : Array.isArray(report.faults)
      ? [...report.faults]
      : [];

  if (!Array.isArray(report.violations)) {
    for (const o of report.open ?? []) {
      rawList.push({
        code: 'OPEN_MANIFOLD',
        id: o.mesh || 'mesh',
        measured: o.boundary || o.nonManifold || 1,
        required: 0,
        message: `${o.mesh || 'mesh'} is not closed (boundary ${o.boundary ?? 0}, non-manifold ${o.nonManifold ?? 0}; limit 0)`,
      });
    }
    for (const o of report.inverted ?? []) {
      rawList.push({ code: 'INVERTED_MANIFOLD', id: o.mesh || 'mesh', message: `${o.mesh || 'mesh'} is turned inside out` });
    }
    for (const o of report.invalid ?? []) {
      const code = o.reason === 'non-finite vertex' ? 'NON_FINITE_VERTEX' : o.reason === 'degenerate scale' ? 'DEGENERATE_SCALE' : 'NON_FINITE_MATRIX';
      rawList.push({ code, id: o.object || 'object', message: `${o.object || 'object'}: ${o.reason || 'invalid transform'}` });
    }
    for (const m of report.mismatches ?? []) {
      rawList.push({
        code: 'SEEK_DIFFERS',
        id: `${m.order}@${m.frame}`,
        frame: m.frame,
        until: m.frame,
        message: `frame ${m.frame} differs in ${m.order} order (expected ${m.expected}, got ${m.got})`,
      });
    }
  }

  return rawList.map((raw) => {
    const code = raw.code ?? 'VIOLATION';
    const id = resolveFindingId(raw, gateName);
    const frame = Number.isFinite(raw.frame) ? raw.frame
      : Number.isFinite(raw.from) ? raw.from
      : Number.isFinite(raw.startFrame) ? raw.startFrame
      : Number.isFinite(raw.at) ? Math.round(raw.at * fps)
      : Number.isFinite(raw.time) ? Math.round(raw.time * fps)
      : null;
    const until = Number.isFinite(raw.until) ? raw.until
      : Number.isFinite(raw.endFrame) ? raw.endFrame
      : Number.isFinite(raw.to) ? raw.to
      : frame;
    const { measured, required } = extractMeasuredAndRequired(raw, code);

    let message = raw.message;
    if (!message) {
      const unit = gateName === 'motion' ? motionUnitOf(code) : '';
      const u = unit ? ` ${unit}` : '';
      const when = frame == null ? '' : until != null && until !== frame ? ` at frames ${frame}..${until}` : ` at frame ${frame}`;
      const valText = measured != null ? ` ${fmtNum(measured)}${u}` : '';
      const limText = required == null ? '' : ` (limit ${Array.isArray(required) ? required.map(fmtNum).join('..') : fmtNum(required)}${u})`;
      message = `${id}: ${code.toLowerCase().replace(/_/g, ' ')}${valText}${limText}${when}`;
    } else if (gateName === 'appearances' && measured != null && !/\blimit\b/i.test(message)) {
      message += required != null ? ` (measured ${fmtNum(measured)}, limit ${fmtNum(required)})` : ` (measured ${fmtNum(measured)})`;
    } else if (required != null && !/\b(limit|required|at least|at most|within|max|min|must be|below|above|under|over)\b|<=|>=/i.test(message)) {
      const limVal = Array.isArray(required)
        ? required.map(fmtNum).join('..')
        : code === 'ANCHOR_CONTRACT' && typeof required === 'number'
          ? `${fmtNum(required * 1000)} mm`
          : code === 'TOO_SMALL' && gateName === 'mirrors' && typeof required === 'number'
            ? `${fmtNum(required)} px`
            : fmtNum(required);
      message = `${message} (limit ${limVal})`;
    }

    const fixHint = formatSuggestedFix(raw.suggestedFix) || defaultAdvice(gateName, code);
    if (fixHint && !/frees it|; /.test(message)) message = `${message}; ${fixHint}`;

    return {
      gate: gateName, code, id, frame, until, message, measured, required,
      ...(code === 'ACCEPT_NOT_NEEDED' ? { partA: raw.partA ?? null, with: raw.with ?? null, from: raw.from ?? null } : {}),
    };
  });
}

// ── Count Extraction & Blindness Detection ───────────────────────────────────

function normalizeCheckedCounts(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { items: raw } : { __invalid: true, key: 'items', value: raw };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        return { __invalid: true, key: k, value: v };
      }
      out[k] = v;
      count++;
    }
    return count > 0 ? out : null;
  }
  return { __invalid: true, key: 'checked', value: raw };
}

function evaluateBlindness(report, checked, mayBeZero, findings) {
  if (typeof report?.blindWhy === 'string' && report.blindWhy) return report.blindWhy;
  if (
    Number.isFinite(report?.framesAsked) &&
    Number.isFinite(report?.framesDone) &&
    report.framesDone < report.framesAsked
  ) {
    return `completed ${report.framesDone} of ${report.framesAsked} frames`;
  }
  if (!checked) return 'gate reported no counts';
  if (checked.__invalid) return `count "${checked.key}" is invalid (${checked.value})`;

  const blindFinding = findings.find((f) => BLIND_CODES.has(f.code));
  if (blindFinding) return blindFinding.message;

  const allowed = new Set(mayBeZero ?? []);
  const findingCodes = new Set(findings.map((f) => f.code));
  const zeros = [];
  let positive = 0;
  for (const [k, v] of Object.entries(checked)) {
    if (!Number.isFinite(v) || v < 0) return `count "${k}" is invalid (${v})`;
    if (v > 0) {
      positive++;
    } else if (!allowed.has(k)) {
      const excusingCodes = ZERO_EXCUSED_BY_CODE[k];
      const excused = excusingCodes && [...findingCodes].some((c) => excusingCodes.has(c));
      if (!excused) zeros.push(k);
    }
  }
  if (positive === 0) return 'all checked counts are zero';
  if (zeros.length > 0) {
    return `count ${zeros.map((z) => `"${z}"`).join(', ')} was 0`;
  }
  return null;
}

// ── Exceptions Validation & Matching ─────────────────────────────────────────

function validateExceptions(exceptions) {
  if (exceptions == null) return [];
  if (!Array.isArray(exceptions)) throw new TypeError('auditScene: exceptions must be an array');
  return exceptions.map((ex, i) => {
    if (!ex || typeof ex !== 'object') {
      throw new RangeError(`auditScene: exceptions[${i}] must be an object`);
    }
    for (const field of ['gate', 'code', 'id', 'why']) {
      if (typeof ex[field] !== 'string' || !ex[field].trim()) {
        throw new RangeError(`auditScene: exceptions[${i}].${field} must be a non-empty string`);
      }
      if (field !== 'why' && WILDCARD_RE.test(ex[field])) {
        throw new RangeError(`auditScene: exceptions[${i}].${field} cannot contain wildcards ("${ex[field]}")`);
      }
    }
    if (ex.most !== undefined && ex.most !== null && (typeof ex.most !== 'number' || !Number.isFinite(ex.most))) {
      throw new RangeError(`auditScene: exceptions[${i}].most must be a finite number`);
    }
    let size = null;
    if (ex.size !== undefined && ex.size !== null) {
      const w = Array.isArray(ex.size) && ex.size.length === 2 ? ex.size[0] : ex.size?.width;
      const h = Array.isArray(ex.size) && ex.size.length === 2 ? ex.size[1] : ex.size?.height;
      if (!(typeof w === 'number' && Number.isFinite(w) && w > 0 && typeof h === 'number' && Number.isFinite(h) && h > 0)) {
        throw new RangeError(`auditScene: exceptions[${i}].size must be [width, height] or { width, height } with positive numbers`);
      }
      size = [w, h];
    }
    return {
      gate: ex.gate.trim(),
      code: ex.code.trim(),
      id: ex.id.trim(),
      most: ex.most ?? null,
      size,
      why: ex.why.trim(),
    };
  });
}

function withinMost(measured, required, most) {
  if (measured === null || measured === undefined) return true;
  if (typeof measured !== 'number' || !Number.isFinite(measured)) return false;
  if (typeof most !== 'number' || !Number.isFinite(most)) return false;
  if (typeof required === 'number' && Number.isFinite(required)) {
    const lo = Math.min(required, most) - 1e-9;
    const hi = Math.max(required, most) + 1e-9;
    return measured >= lo && measured <= hi;
  }
  if (Array.isArray(required) && required.length === 2 && required.every(Number.isFinite)) {
    const [rLo, rHi] = required;
    if (measured < rLo) return most <= rLo + 1e-9 && measured >= most - 1e-9;
    if (measured > rHi) return most >= rHi - 1e-9 && measured <= most + 1e-9;
    return true;
  }
  // Without a numeric `required`, direction (upper vs lower bound) is ambiguous — refuse instead of accepting backwards.
  return false;
}

function distanceFromRequired(measured, required) {
  if (typeof measured !== 'number' || !Number.isFinite(measured)) return 0;
  if (typeof required === 'number' && Number.isFinite(required)) return Math.abs(measured - required);
  if (Array.isArray(required) && required.length === 2 && required.every(Number.isFinite)) {
    if (measured < required[0]) return required[0] - measured;
    if (measured > required[1]) return measured - required[1];
    return 0;
  }
  return Math.abs(measured);
}

// ── Built-in Gates (`SCENE_GATES`) ───────────────────────────────────────────

function buildAppearancesWatch(ctx) {
  if (ctx.watch && typeof ctx.watch === 'object') return ctx.watch;
  const watch = {};
  for (const [name, fig] of Object.entries(ctx.figures)) {
    if (fig?.root) watch[name] = fig.root;
  }
  for (const { obj, tag, underFigure } of ctx.tags.props) {
    if (underFigure) continue;
    const key = tag.id || obj.name;
    if (key && !Object.prototype.hasOwnProperty.call(watch, key)) watch[key] = obj;
  }
  return watch;
}

function makeWrappedEval(ctx) {
  const { frames, pose } = ctx;
  const start = frames[0];
  const n = frames.length;
  return (f) => {
    const idx = (((Math.round(f) - start) % n) + n) % n;
    pose(frames[idx]);
  };
}

function defineGate(spec) {
  const { zeroWhen, ...rest } = spec;
  const mayBeZeroOf = zeroWhen
    ? (ctx, rep) => {
        const z = typeof spec.mayBeZeroOf === 'function' ? [...spec.mayBeZeroOf(ctx, rep)] : [];
        for (const [k, cond] of Object.entries(zeroWhen)) {
          if (cond(ctx)) z.push(...k.split(','));
        }
        return z;
      }
    : spec.mayBeZeroOf;
  return Object.freeze({
    ...rest,
    ...(mayBeZeroOf ? { mayBeZeroOf } : {}),
    needs: Object.freeze([...(spec.needs ?? [])]),
    mayBeZero: Object.freeze([...(spec.mayBeZero ?? [])]),
  });
}

function buildSceneGates() {
  // ── Bones (`restClothes()` active) ────────────────────────────────────────
  const motionGate = defineGate({
    name: 'motion',
    needs: ['figures', 'evalFrame', 'frames'],
    reads: 'bones',
    applies(ctx) {
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      if (ctx.still) return 'declared still';
      if (!ctx.contiguous) return 'needs contiguous frames';
      return true;
    },
    watch(ctx) {
      const extra = ctx.loop ? Math.min(ctx.frames.length, Math.round(0.5 * ctx.fps)) : 0;
      if (ctx.frames.length + extra < MOTION_MIN_SAMPLES) return null;
      if (Math.abs(ctx.fps - 60) > 1e-6 || !ctx.contiguous) return null;
      const probe = createMotionEnvelopeProbe(ctx.figures);
      const start = ctx.frames[0];
      const n = ctx.frames.length;
      return {
        loopExtend: true,
        frame(f) {
          probe.sample(f);
        },
        report() {
          const r = probe.report();
          if (!ctx.loop) return r;
          const violations = wrapLoopFindings(r.violations, start, n);
          return { ...r, ok: violations.length === 0, violations };
        },
      };
    },
    run(ctx) {
      const start = ctx.frames[0];
      const n = ctx.frames.length;
      const extra = ctx.loop ? Math.min(n, Math.round(0.5 * ctx.fps)) : 0;
      if (n + extra < MOTION_MIN_SAMPLES) {
        return {
          ok: false,
          blindWhy: `clip has only ${n} frames; motion needs at least ${MOTION_MIN_SAMPLES} frames (pass at least ${MOTION_MIN_SAMPLES} frames or set still: true)`,
          violations: [],
          checked: { figures: ctx.figureList.length, samples: 0 },
        };
      }
      const endIncl = start + n - 1 + extra;
      const r = auditMotionEnvelope(ctx.figures, ctx.loop ? makeWrappedEval(ctx) : ctx.pose, start, endIncl, { fps: ctx.fps });
      if (!ctx.loop) return r;
      const violations = wrapLoopFindings(r.violations, start, n);
      return { ...r, ok: violations.length === 0, violations };
    },
  });

  const handsGate = defineGate({
    name: 'hands',
    needs: ['figures', 'evalFrame', 'frames'],
    reads: 'bones',
    applies(ctx) {
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      if (!ctx.contiguous) return 'needs contiguous frames';
      return true;
    },
    run(ctx) {
      const n = ctx.frames.length;
      const start = ctx.frames[0];
      const end = ctx.loop ? start + n : ctx.frames[n - 1];
      return auditHandFlips(ctx.figures, ctx.pose, start, end, { fps: ctx.fps, loop: ctx.loop });
    },
  });

  const armsGate = defineGate({
    name: 'arms',
    needs: ['figures', 'frames'],
    reads: 'bones',
    applies(ctx) {
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.frames.length) return 'no frames';
      if (ctx.frames.length > 1 && !ctx.evalFrame) return 'needs evalFrame';
      return true;
    },
    run(ctx) {
      const n = ctx.frames.length;
      const start = ctx.frames[0];
      const extra = ctx.loop && ctx.contiguous && n > 1 ? Math.min(n, Math.round(0.5 * ctx.fps)) : 0;
      const runs = ctx.contiguous ? [[start, start + n - 1 + extra]] : splitContiguousRuns(ctx.frames);
      const evalFn = ctx.loop && ctx.contiguous && n > 1 ? makeWrappedEval(ctx) : ctx.pose;
      const violations = [];
      const warnings = [];
      const perFigure = {};
      let arms = 0;

      for (const fig of ctx.figureList) {
        const figViols = [];
        let figArms = 0;
        let lastRep = null;
        for (const [rStart, rEnd] of runs) {
          const r = auditArmPosture(fig, evalFn, rStart, rEnd, { fps: ctx.fps });
          figViols.push(...r.violations);
          warnings.push(...(r.warnings ?? []));
          figArms = Math.max(figArms, r.checked?.arms ?? 0);
          lastRep = r;
        }
        violations.push(...(ctx.loop && ctx.contiguous && n > 1 ? wrapLoopFindings(figViols, start, n) : figViols));
        perFigure[fig.name || 'figure'] = lastRep;
        arms += figArms;
      }

      return { ok: violations.length === 0, violations, warnings, perFigure, checked: { frames: n, arms } };
    },
  });

  const talkGate = defineGate({
    name: 'talk',
    needs: ['figures', 'evalFrame', 'frames', 'talk'],
    reads: 'bones',
    // Tallies of optional listener dispositions that stay 0 in healthy direct conversations.
    mayBeZero: ['aside', 'still', 'shortLines', 'hidden'],
    applies(ctx) {
      if (!ctx.talk) return 'needs talk';
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      return true;
    },
    run(ctx) {
      const rec = ctx.getTalkRecording();
      const project = ctx.view ? createProjector(ctx.view.camera, ctx.view.width, ctx.view.height) : null;
      const rt = auditTalk(rec, ctx.talk, { project, height: ctx.view?.height ?? null });
      const rd = auditDarts(rec, { loop: ctx.loop });
      const violations = [...rt.violations, ...rd.violations];
      const mayBeZero = ['aside', 'still', 'shortLines', 'hidden'];
      const acts = ctx.talk.acts ?? [];
      const hasSpeakers = acts.some((a) => a.role === 'speaker');
      const hasListeners = acts.some((a) => a.role === 'listener');
      const hasHands = acts.some((a) => a.hands?.some(Boolean));
      const hasStrokes = acts.some((a) => a.hands?.some((h) => h?.moves?.some((m) => m.kind === 'stroke' && m.hit != null)));
      if (!project || !hasSpeakers) mayBeZero.push('sizes');
      if (!hasSpeakers) mayBeZero.push('lines');
      if (!hasListeners || rt.checked.aside + rt.checked.still + rt.checked.shortLines + rt.checked.hidden > 0) {
        mayBeZero.push('listeners');
      }
      if (!hasHands) mayBeZero.push('hands');
      if (!hasStrokes) mayBeZero.push('strokes');
      return {
        ok: violations.length === 0,
        violations,
        warnings: rt.warnings ?? [],
        rest: rt.rest,
        talk: rt,
        darts: rd,
        checked: { ...rt.checked, dartLimbs: rd.checked.limbs },
        mayBeZero,
      };
    },
  });

  const lifeGate = defineGate({
    name: 'life',
    needs: ['figures', 'evalFrame', 'frames', 'life'],
    reads: 'bones',
    applies(ctx) {
      if (!ctx.life) return 'needs life';
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      return true;
    },
    run(ctx) {
      const rec = ctx.getTalkRecording();
      const project = ctx.view ? createProjector(ctx.view.camera, ctx.view.width, ctx.view.height) : null;
      const rl = auditLife(rec, ctx.life, { project, height: ctx.view?.height ?? null });
      const mayBeZero = [];
      if (!project) mayBeZero.push('seconds');
      const fullLoop = Number.isFinite(ctx.life.loop) && ctx.frames.length >= Math.round(ctx.life.loop * ctx.fps);
      if (!fullLoop) mayBeZero.push('joins');
      const hasActions = Object.values(ctx.life.spans ?? {}).some((spans) => spans.some((s) => s.kind === 'action'));
      if (!hasActions) mayBeZero.push('actions');
      return { ...rl, mayBeZero };
    },
  });

  // ── Cloth (drawn garments, outside `restClothes()`) ───────────────────────
  const bodiesEntry = defineGate({
    name: bodiesGate.name,
    needs: ['root', 'figures', 'frames'],
    reads: 'cloth',
    // `things` is 0 without props/furniture, `skipped` is 0 with no nested solids, `gapsSkipped` is 0 on contiguous frames.
    // `betweenFrames` is 0 whenever no adjacent step fits within `body_gate`'s 0.1 s sweep rule (`FRAME_GAPS_SKIPPED`).
    mayBeZero: ['things', 'skipped', 'gapsSkipped'],
    mayBeZeroOf: (ctx) => (!hasSweepableStep(ctx.frames, ctx.fps) ? ['betweenFrames'] : []),
    applies(ctx) {
      if (!ctx.figureList.length) return 'no active figures';
      if (!ctx.frames.length) return 'no frames';
      if (ctx.frames.length > 1 && !ctx.evalFrame) return 'needs evalFrame';
      return bodiesGate.applies({ root: ctx.root, figures: ctx.figures });
    },
    run(ctx) {
      if (ctx.bakedFigures.size > 0) {
        throw new Error(`figure(s) ${[...ctx.bakedFigures].join(', ')} are baked; build the scene with bake: false`);
      }
      return bodiesGate.run({
        root: ctx.root,
        figures: ctx.figures,
        evalFrame: ctx.pose,
        frames: ctx.frames,
        fps: ctx.fps,
        loop: ctx.loop && ctx.frames.length > 1,
        stage: ctx.bodyStage ?? 'quick',
        accept: ctx.bodyAccepts ?? [],
      });
    },
  });

  const appearancesGate = defineGate({
    name: 'appearances',
    needs: ['root', 'camera', 'evalFrame', 'frames'],
    reads: 'cloth',
    // Healthy scenes have zero sudden changes, so no visibility rays need to be cast for doubts.
    mayBeZero: ['changes', 'rays'],
    applies(ctx) {
      if (!ctx.view) return 'needs camera';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      if (!ctx.contiguous) return 'needs contiguous frames';
      if (!Object.keys(buildAppearancesWatch(ctx)).length) return 'no people or tagged props to watch';
      return true;
    },
    run(ctx) {
      return auditAppearances({
        root: ctx.root,
        camera: ctx.view.camera,
        width: ctx.view.width,
        height: ctx.view.height,
        evalFrame: ctx.pose,
        frames: ctx.frames,
        fps: ctx.fps,
        loop: ctx.loop,
        watch: buildAppearancesWatch(ctx),
        ...(ctx.director ? { director: ctx.director } : {}),
      });
    },
  });

  const crossingsGate = defineGate({
    name: 'crossings',
    needs: ['root', 'figures', 'camera', 'evalFrame', 'frames'],
    reads: 'cloth',
    applies(ctx) {
      if (!ctx.view) return 'needs camera';
      if (ctx.figureList.length < 2) return 'needs at least two active figures';
      if (!ctx.evalFrame) return 'needs evalFrame';
      if (ctx.frames.length < 2) return 'single frame';
      if (!ctx.contiguous) return 'needs contiguous frames';
      return true;
    },
    run(ctx) {
      return auditSightCrossings({
        root: ctx.root,
        figures: ctx.figures,
        camera: ctx.view.camera,
        width: ctx.view.width,
        height: ctx.view.height,
        evalFrame: ctx.pose,
        frames: ctx.frames,
        fps: ctx.fps,
        loop: ctx.loop,
      });
    },
  });

  const hairGate = defineGate({
    name: 'hair',
    needs: ['root', 'figures'],
    reads: 'cloth',
    applies(ctx) {
      return ctx.figureList.some((f) => Boolean(f.hair?.meshes?.length)) ? true : 'no figures with dressed hair';
    },
    run(ctx) {
      const list = ctx.figureList.filter((f) => Boolean(f.hair?.meshes?.length));
      const frames = ctx.frames;
      const faults = [];
      const totals = { head: 0, face: 0, hat: 0, collar: 0, hands: 0 };
      const absent = { head: true, face: true, hat: true, collar: true, hands: true };
      const perFigure = {};

      for (const fig of list) {
        const others = ctx.figureList.filter((o) => o !== fig);
        const r = auditHair(fig, {
          frames: frames.length,
          evaluate: (i) => ctx.pose(frames[i]),
          others,
        });
        perFigure[fig.name || 'figure'] = r;
        for (const key of Object.keys(totals)) {
          const c = r.checks?.[key];
          totals[key] += c?.tested ?? 0;
          if (c && !c.absent) absent[key] = false;
        }
        for (const f of r.faults ?? []) {
          faults.push({
            ...f,
            id: `${fig.name || 'figure'}${f.part ? ` ${f.part}` : ''}`,
            frame: Number.isFinite(f.frame) ? (frames[f.frame] ?? f.frame) : null,
          });
        }
      }

      const mayBeZero = Object.keys(absent).filter((k) => absent[k]);
      return { ok: faults.length === 0, faults, perFigure, checked: totals, mayBeZero };
    },
  });

  const footwearGate = defineGate({
    name: 'footwear',
    needs: ['root', 'figures'],
    reads: 'cloth',
    // `planted` can be 0 when all frames are seated or airborne.
    mayBeZero: ['planted'],
    applies(ctx) {
      return ctx.figureList.some((f) => Boolean(f.footwear)) ? true : 'no figures with worn footwear';
    },
    run(ctx) {
      const list = ctx.figureList.filter((f) => Boolean(f.footwear));
      const frames = ctx.frames;
      const violations = [];
      const totals = { feet: 0, planted: 0, points: 0, surfaces: 0, trousers: 0 };
      const perFigure = {};

      for (const fig of list) {
        const ground = ctx.ground ?? (() => fig.root?.parent?.matrixWorld?.elements?.[13] ?? 0);
        const r = auditWornFootwear(fig, {
          frames: frames.length,
          evaluate: (i) => ctx.pose(frames[i]),
          ground,
        });
        perFigure[fig.name || 'figure'] = r;
        for (const k of Object.keys(totals)) totals[k] += r.checked?.[k] ?? 0;
        for (const v of r.violations ?? []) {
          violations.push({
            ...v,
            frame: Number.isFinite(v.frame) ? (frames[v.frame] ?? v.frame) : null,
          });
        }
      }

      return { ok: violations.length === 0, violations, perFigure, checked: totals };
    },
  });

  // ── First Frame (posed once, dressed) ─────────────────────────────────────
  const firstFrameRootGate = (name, applies, run, extra = {}) =>
    defineGate({ name, needs: ['root'], reads: 'first frame', applies, run, ...extra });

  const spatialGate = firstFrameRootGate(
    'spatial',
    (c) => (c.tags.props.length + c.tags.surfaces + c.tags.furniture + c.tags.corridors + c.tags.doors > 0 ? true : 'no spatial tags'),
    (c) => auditSceneSpatial(c.root),
    {
      counts: (r) => r?.checked ?? (r?.stats ? { props: r.stats.props, surfaces: r.stats.surfaces, furniture: r.stats.furniture, corridors: r.stats.corridors ?? 0, doors: r.stats.doors ?? 0 } : null),
      zeroWhen: { props: (c) => !c.tags.props.length, surfaces: (c) => !c.tags.surfaces, furniture: (c) => !c.tags.furniture, corridors: (c) => !c.tags.corridors, doors: (c) => !c.tags.doors },
    },
  );
  const bordersGate = firstFrameRootGate(
    'borders',
    (c) => (c.tags.hardWalls + c.tags.borders + c.tags.enclosures + c.tags.exclusionZones > 0 ? true : 'no border tags'),
    (c) => auditPhysicalBorders(c.root),
    {
      counts: (r) => r?.checked ?? (r?.stats ? { walls: r.stats.walls, borders: r.stats.borders, enclosures: r.stats.enclosures, exclusionZones: r.stats.exclusionZones } : null),
      zeroWhen: { walls: (c) => !c.tags.hardWalls, borders: (c) => !c.tags.borders, enclosures: (c) => !c.tags.enclosures, exclusionZones: (c) => !c.tags.exclusionZones },
    },
  );
  const plausibilityGate = firstFrameRootGate(
    'plausibility',
    (c) => (c.tags.physicsBodies > 0 ? true : 'no physical or anchor tags'),
    (c) => auditPhysicalPlausibility(c.root),
    {
      counts: (r) => r?.checked ?? (r?.stats ? { bodies: Math.max(r.stats.dimension?.checked ?? 0, r.stats.mass?.checked ?? 0, r.stats.tipping?.checked ?? 0, r.stats.com?.checked ?? 0, r.stats.anchors?.checked ?? 0) } : null),
    },
  );
  const frameGate = defineGate({
    name: 'frame',
    needs: ['root', 'camera'],
    reads: 'first frame',
    applies: (c) => (!c.view ? 'needs camera' : c.tags.keyProps + c.tags.focals === 0 ? 'no key props or focal targets' : true),
    run: (c) => auditFrameSpatial(c.root, c.view.camera, {
      width: c.view.width, height: c.view.height,
      ...(c.interactions ? { interactions: c.interactions } : {}),
      ...(c.captions === true ? {} : { limits: { ccSafeY4k: Infinity } }),
    }),
    noteOf: (c) => (c.captions === true ? null : 'caption strip not asked for'),
    counts: (r) => r?.checked ?? (r?.stats ? { keyProps: r.stats.keyProps, heads: r.stats.heads, focals: r.stats.focals, meshes: r.stats.meshes } : null),
    zeroWhen: { keyProps: (c) => !c.tags.keyProps, heads: (c) => !c.tags.heads, focals: (c) => !c.tags.focals },
  });
  const collisionsGate = defineGate({
    name: 'collisions', needs: ['root'], reads: 'cloth',
    applies: c => c.tags.props.length + c.tags.furniture > 0 || 'no tagged props or furniture',
    // People belong to the body gate. Sample the props on the shared dressed
    // walk, including pickups that are still resting on the first frame.
    watch(c) {
      const figures = [], violations = [];
      let stats = null, previous = null, last = null, sampled = 0, moving = false, strapPairs = 0;
      const straps = new Map();
      let sweptStraps = 0;
      const finishStraps = entry => {
        const r = entry.probe.report();
        sweptStraps += r.checked.pairs;
        for (const v of r.violations) {
          if (v.code !== 'SURFACE_OVERLAP') violations.push(v);
        }
      };
      return {
        loopExtend: c.loop && c.contiguous && !c.still,
        frame(f) {
          const join = f > c.frames.at(-1);
          if (join && f !== c.frames.at(-1) + 1) return;
          for (const figure of c.figureList) {
            const worn = figure.pose?.carryProp;
            if (worn?.state?.mode !== 'backpack' || !isStageShown(figure.root) || !isStageShown(worn.prop)) continue;
            let entry = straps.get(figure);
            if (!entry || entry.prop !== worn.prop || entry.last !== f - 1) {
              if (entry) finishStraps(entry);
              entry = { prop: worn.prop, probe: watchStraps(figure, worn.prop) };
              straps.set(figure, entry);
            }
            entry.probe.frame(f);
            entry.last = f;
            if (join) continue;
            const r = auditStrapClearance({ figure, prop: worn.prop });
            strapPairs += r.checked.pairs;
            for (const v of r.violations) violations.push({ ...v, frame: f });
          }
          const active = c.tags.props.some(({ obj }) => {
            const tag = obj.userData.nx?.prop;
            return tag?.held || tag?.dynamic;
          });
          if (!stats || (!c.still && (active || moving))) {
            const before = f === last + 1 ? previous : null;
            const r = auditCollisions(c.root, { figures, previous: before });
            stats ??= r.stats;
            sampled++;
            for (const v of r.violations) {
              if (join && v.code !== 'SWEPT_TUNNELING_COLLISION') continue;
              violations.push({ ...v, frame: join ? c.frames[0] : f });
            }
          }
          // The first loaded frame of a pickup also needs its incoming path.
          if (c.tags.props.length && !c.still) previous = snapshotCollisionState(c.root, figures, previous);
          moving = active;
          last = f;
        },
        report() {
          for (const entry of straps.values()) finishStraps(entry);
          return { ok: !violations.length, violations, checked: {
            frames: sampled, props: stats?.props ?? 0, furniture: stats?.furniture ?? 0, solids: stats?.solids ?? 0,
            ...(strapPairs ? { strapPairs, sweptStraps } : {}),
          } };
        },
      };
    },
    zeroWhen: { props: c => !c.tags.props.length, 'furniture,solids': c => !c.tags.furniture },
  });
  const solidsGate = firstFrameRootGate('solids', (c) => (c.tags.solids > 0 ? true : 'no closed solid meshes'), (c) => auditManifolds(c.root), {
    counts: (r) => (typeof r?.checked === 'number' ? { solids: r.checked, triangles: r.triangles ?? 0 } : r?.checked),
  });
  const transformsGate = firstFrameRootGate('transforms', (c) => (c.tags.meshes > 0 ? true : 'no meshes'), (c) => auditTransforms(c.root), {
    counts: (r) => r?.checked ?? (typeof r?.objects === 'number' ? { objects: r.objects, vertices: r.vertices ?? 0 } : null),
  });
  const connectionsGate = firstFrameRootGate('connections', (c) => (c.tags.lines > 0 ? true : 'no tagged lines'), (c) => auditConnections(c.root));
  const pavingGate = firstFrameRootGate('paving', (c) => (c.tags.pavings > 0 ? true : 'no paving'), (c) => auditPaving(c.root));
  const kerbsGate = firstFrameRootGate('kerbs', (c) => (c.tags.kerbs > 0 ? true : 'no kerbs'), (c) => auditKerbs(c.root));
  const gulliesGate = firstFrameRootGate('gullies', (c) => (c.tags.gullies > 0 ? true : 'no gullies'), (c) => auditGullies(c.root));
  const streetscapeGate = firstFrameRootGate(
    'streetscape',
    (c) => (c.tags.signTexts + c.tags.mountable + c.tags.streetLines + c.tags.patches > 0 ? true : 'no streetscape tags'),
    (c) => auditStreetscape(c.root),
    { zeroWhen: { legibility: (c) => !c.tags.signTexts, mounting: (c) => !c.tags.mountable, lines: (c) => !c.tags.streetLines, walking: (c) => !c.tags.patches } },
  );
  const lightingGate = firstFrameRootGate(
    'lighting',
    (c) => (c.tags.emitters > 0 || c.pool?.emitters?.length > 0 ? true : 'no light emitters'),
    (c) => auditLighting({ root: c.root, pool: c.pool ?? null }),
    { counts: (r) => r?.checked ?? (r?.metrics ? { emitters: r.metrics.emitters } : null) },
  );
  const signsGate = defineGate({
    name: 'signs',
    needs: ['root', 'camera'],
    reads: 'first frame',
    applies: (c) => (!c.view ? 'needs camera' : c.tags.signFields > 0 ? true : 'no signs with lettering'),
    run: (c) => auditSignsSeen(c.root, { camera: c.view.camera, width: c.view.width, height: c.view.height, frames: [c.firstFrame] }),
  });
  const mirrorsGate = defineGate({
    name: 'mirrors',
    needs: ['root', 'camera'],
    reads: 'first frame',
    mayBeZero: ['subjects'],
    applies: (c) => (!c.view ? 'needs camera' : !c.tags.mirrors ? 'no mirrors' : c.view.camera?.isPerspectiveCamera ? 'needs orthographic camera' : true),
    run: (c) => auditMirrors(c.root, { camera: c.view.camera, width: c.view.width, height: c.view.height, frames: [c.firstFrame] }),
  });
  const purityGate = defineGate({
    name: 'purity',
    needs: ['director', 'frames'],
    reads: 'first frame',
    applies: (c) => (!c.director || typeof c.director.signature !== 'function' ? 'needs director' : c.frames.length >= 2 ? true : 'single frame'),
    run: (c) => auditSeekParity(c.director, spreadSamples(c.frames, 12)),
    counts: (r) => (typeof r?.frames === 'number' ? { frames: r.frames } : r?.checked),
  });

  return Object.freeze([
    motionGate, handsGate, armsGate, talkGate, lifeGate,
    bodiesEntry, appearancesGate, crossingsGate, hairGate, footwearGate,
    spatialGate, bordersGate, plausibilityGate, frameGate, collisionsGate,
    solidsGate, transformsGate, connectionsGate, pavingGate, kerbsGate,
    gulliesGate, streetscapeGate, lightingGate, signsGate, mirrorsGate, purityGate,
  ]);
}

/** Frozen list of every general gate that `auditScene()` runs when applicable. */
export const SCENE_GATES = buildSceneGates();

/** Opt in to continuous triangle checks on selected dressed mesh pairs. */
export const surfaceClearanceGate = Object.freeze({
  name: 'surfaceClearance', reads: 'cloth',
  applies: c => c.surfacePairs != null || 'no surface pairs declared',
  watch(c) {
    if (!c.contiguous && c.frames.length > 1) throw new RangeError('Surface clearance needs consecutive frames');
    const probe = createSurfaceClearanceProbe(c.surfacePairs);
    const end = c.frames.at(-1);
    return {
      loopExtend: c.loop && c.frames.length > 1,
      frame(f) { if (f <= end + 1) probe.frame(f); },
      report: probe.report,
    };
  },
});

// ── Main Entry Point (`auditScene`) ──────────────────────────────────────────

function validateGateList(gates) {
  if (!Array.isArray(gates)) throw new TypeError('auditScene: gates must be an array');
  const names = new Set();
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    if (!g || typeof g.name !== 'string' || !g.name.trim()) {
      throw new RangeError(`auditScene: gates[${i}] needs a non-empty name`);
    }
    if (names.has(g.name)) throw new RangeError(`auditScene: duplicate gate "${g.name}"`);
    if (typeof g.applies !== 'function') {
      throw new RangeError(`auditScene: gate "${g.name}" needs an applies(input) function`);
    }
    if (typeof g.run !== 'function' && typeof g.watch !== 'function') {
      throw new RangeError(`auditScene: gate "${g.name}" needs a run(input) or watch(input) function`);
    }
    names.add(g.name);
  }
  return names;
}

function validateInputAndOptions(input, options) {
  if (!input || typeof input !== 'object') throw new TypeError('auditScene: input must be an object');
  for (const key of Object.keys(input)) {
    if (!KNOWN_INPUT_KEYS.has(key)) {
      throw new RangeError(`auditScene: unknown input key "${key}"`);
    }
  }
  if (options != null) {
    if (typeof options !== 'object') throw new TypeError('auditScene: options must be an object');
    for (const key of Object.keys(options)) {
      if (!KNOWN_OPTION_KEYS.has(key)) {
        throw new RangeError(`auditScene: unknown option "${key}" (expected gates, expect, exceptions)`);
      }
    }
  }
  if (input.frames !== undefined && input.frames !== null) {
    if (!Array.isArray(input.frames) || input.frames.length === 0) {
      throw new RangeError('auditScene: frames must be a non-empty array');
    }
  } else if (input.end !== undefined && input.end !== null) {
    const start = input.start ?? 0;
    if (!Number.isFinite(start) || !Number.isFinite(input.end) || !(input.end > start)) {
      throw new RangeError(`auditScene: expected finite end > start (got start=${start}, end=${input.end})`);
    }
  }
}

/**
 * Runs every applicable gate from `gates` on `input` in three phases:
 *   1. Bones inside `restClothes()` (shared `watch` walk first, then standalone)
 *   2. Cloth dressed (shared `watch` walk first, then standalone; refuses resting clothes)
 *   3. First frame posed once, dressed (refuses resting clothes; `purity` last)
 *
 * Every gate receives its own frozen context snapshot so no gate can mutate what the next gate sees.
 */
export function auditScene(input, options = {}) {
  const totalStart = now();
  validateInputAndOptions(input, options);
  const { gates = [...SCENE_GATES, ...(input.supportTransfers == null ? [] : [supportTransferGate]),
    ...(input.surfacePairs == null ? [] : [surfaceClearanceGate])],
    expect = [], exceptions = [] } = options ?? {};

  const knownNames = validateGateList(gates);
  if (!Array.isArray(expect)) throw new TypeError('auditScene: expect must be an array of gate names');
  for (const name of expect) {
    if (!knownNames.has(name)) throw new RangeError(`auditScene: unknown gate "${name}" in expect`);
  }
  const excList = validateExceptions(exceptions);

  // 1. Normalize input and pose the first frame (throws if stage is switched off).
  const parsed = readAuditInput(input, { name: 'auditScene', needs: ['root'] });
  const rawFrames = parsed.frames.length ? parsed.frames : [parsed.start ?? 0];
  const firstFrame = rawFrames[0];
  parsed.pose(firstFrame);

  // Discover figures from root when caller left `figures` undefined; refuse empty or partial subsets omitting scene figures.
  const discoveredFigures = discoverFigures(parsed.root);
  const allFiguresMap = input.figures === undefined ? discoveredFigures : parsed.figures;
  const allFiguresList = Object.values(allFiguresMap);
  if (input.figures !== undefined) {
    const providedSet = new Set(allFiguresList);
    const missing = Object.entries(discoveredFigures)
      .filter(([name, fig]) => !providedSet.has(fig) && !Object.prototype.hasOwnProperty.call(allFiguresMap, name))
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new RangeError(
        `auditScene: figures omits figure(s) present in the scene (${missing.join(', ')}); omit figures to audit all of them`,
      );
    }
  }

  // 2. First look (clothes at rest, every frame): detect away figures and verify at least one mesh is visible.
  let totalPosingMs = 0;
  const away = [];
  const activeFigures = {};
  let anyMeshShown = false;

  if (allFiguresList.length > 0) {
    const shownCounts = Object.fromEntries(Object.keys(allFiguresMap).map((k) => [k, 0]));
    const tLook = now();
    restClothes(allFiguresList, () => {
      for (let i = 0; i < rawFrames.length; i++) {
        const f = rawFrames[i];
        if (parsed.evalFrame) {
          parsed.pose(f);
        } else if (!isStageShown(parsed.root)) {
          throw new RangeError('auditScene: the stage is switched off; pose it through director.evaluate(frame)');
        }
        if (!anyMeshShown && hasAnyShownMesh(parsed.root)) anyMeshShown = true;
        for (const [name, fig] of Object.entries(allFiguresMap)) {
          if (fig?.root && isStageShown(fig.root)) shownCounts[name]++;
        }
      }
    });
    totalPosingMs += now() - tLook;
    for (const [name, fig] of Object.entries(allFiguresMap)) {
      if (shownCounts[name] > 0) activeFigures[name] = fig;
      else away.push(name);
    }
  } else {
    anyMeshShown = hasAnyShownMesh(parsed.root);
    if (!anyMeshShown && parsed.evalFrame && rawFrames.length > 1) {
      const tLook = now();
      for (let i = 1; i < rawFrames.length && !anyMeshShown; i++) {
        parsed.pose(rawFrames[i]);
        if (hasAnyShownMesh(parsed.root)) anyMeshShown = true;
      }
      parsed.pose(firstFrame);
      totalPosingMs += now() - tLook;
    }
  }

  const activeFiguresList = Object.values(activeFigures);
  const allAway = allFiguresList.length > 0 && activeFiguresList.length === 0;

  // 3. Read scene tags across the whole tree (hidden or not) and ask each gate if it applies.
  const { tags, bakedFigures } = scanScene(parsed.root, activeFiguresList);
  const allMeshesHidden = tags.meshes > 0 && !anyMeshShown;
  const contiguous = isContiguousUnit(rawFrames);

  let currentPoseMs = 0;
  let poseCallCount = 0;
  const timedPose = (f) => {
    poseCallCount++;
    const t0 = now();
    if (typeof f === 'function') {
      f();
      parsed.root.updateMatrixWorld(true);
    } else {
      parsed.pose(f);
    }
    currentPoseMs += now() - t0;
  };
  const forbidPoseInWatchFrame = () => {
    throw new Error('auditScene: watcher.frame() must not re-pose the scene during a shared walk');
  };

  let cachedTalkRec = null;
  const getTalkRecording = () => {
    if (!cachedTalkRec) {
      const n = rawFrames.length;
      if (contiguous) {
        cachedTalkRec = recordTalk(activeFigures, timedPose, rawFrames[0], rawFrames[n - 1], { fps: parsed.fps });
      } else {
        cachedTalkRec = recordTalk(activeFigures, (i) => timedPose(rawFrames[i]), 0, n - 1, { fps: parsed.fps });
      }
    }
    return cachedTalkRec;
  };

  const baseCtx = {
    root: parsed.root,
    camera: input.camera ?? parsed.view?.camera ?? null,
    width: parsed.view?.width ?? input.width ?? null,
    height: parsed.view?.height ?? input.height ?? null,
    view: parsed.view,
    start: rawFrames[0],
    end: rawFrames[rawFrames.length - 1] + 1,
    firstFrame,
    fps: parsed.fps,
    loop: parsed.loop,
    still: input.still === true,
    contiguous,
    talk: input.talk ?? null,
    life: input.life ?? null,
    director: input.director ?? null,
    captions: input.captions === true,
    interactions: input.interactions ?? null,
    supportTransfers: input.supportTransfers ?? null,
    surfacePairs: input.surfacePairs ?? null,
    bodyAccepts: input.bodyAccepts ?? [],
    bodyStage: input.bodyStage ?? 'quick',
    pool: input.pool ?? null,
    watch: input.watch ?? null,
    ground: input.ground ?? null,
    bakedFigures: new Set(bakedFigures),
    getTalkRecording,
  };

  /** Fresh isolated, frozen context per gate so no gate can mutate what the next gate sees. */
  const makeGateCtx = ({ poseFn = timedPose, hideDirector = false } = {}) =>
    Object.freeze({
      ...baseCtx,
      director: hideDirector ? null : baseCtx.director,
      figures: Object.freeze({ ...activeFigures }),
      figureList: Object.freeze([...activeFiguresList]),
      allFigures: Object.freeze({ ...allFiguresMap }),
      frames: Object.freeze([...rawFrames]),
      tags: Object.freeze({ ...tags, props: Object.freeze([...tags.props]) }),
      bakedFigures: new Set(bakedFigures),
      evalFrame: parsed.evalFrame ? poseFn : null,
      pose: poseFn,
    });

  const snapshotVis = () => {
    const snap = [];
    parsed.root.traverse((o) => {
      snap.push(o, o.visible);
    });
    return snap;
  };
  const restoreVis = (snap) => {
    for (let i = 0; i < snap.length; i += 2) {
      if (snap[i].visible !== snap[i + 1]) snap[i].visible = snap[i + 1];
    }
  };

  const gateResult = (name, state, why, { checked = null, findings = [], ms = 0, posing = 0, report = null } = {}) => ({
    name,
    state,
    why,
    checked,
    findings,
    ms,
    posing,
    report,
  });

  const resultsByName = new Map();
  const applicable = { bones: [], cloth: [], 'first frame': [] };

  for (const gate of gates) {
    let appliesRes;
    try {
      appliesRes = gate.applies(makeGateCtx());
    } catch (err) {
      resultsByName.set(gate.name, gateResult(gate.name, 'blind', `applies threw: ${err?.message || String(err)}`));
      continue;
    }

    if (appliesRes !== true) {
      const needsText = Array.isArray(gate.needs) && gate.needs.length ? `needs ${gate.needs.join(', ')}` : 'does not apply';
      const why = typeof appliesRes === 'string' && appliesRes.trim() ? appliesRes.trim() : needsText;
      resultsByName.set(gate.name, gateResult(gate.name, 'not needed', why));
      continue;
    }

    const bucket = gate.reads === 'bones' || gate.reads === 'first frame' ? gate.reads : 'cloth';
    applicable[bucket].push(gate);
  }

  const allWarnings = [];
  const metaCtx = makeGateCtx();

  function finalizeGate(gate, rawReport, elapsedMs, poseMs, caughtError = null) {
    if (caughtError) {
      const msg = caughtError?.message || String(caughtError);
      const bakedHint =
        /baked|bake:\s*false|drawn parts found/i.test(msg) && !/bake:\s*false/i.test(msg)
          ? `${msg} (build the scene with bake: false)`
          : msg;
      resultsByName.set(
        gate.name,
        gateResult(gate.name, 'blind', bakedHint, { ms: round(Math.max(0, elapsedMs - poseMs)), posing: round(poseMs) }),
      );
      return;
    }

    const rawCounts = typeof gate.counts === 'function' ? gate.counts(rawReport) : rawReport?.checked;
    const checked = normalizeCheckedCounts(rawCounts);
    const findings = normalizeFindings(gate.name, rawReport, parsed.fps);
    const mayBeZero = [
      ...(Array.isArray(gate.mayBeZero) ? gate.mayBeZero : []),
      ...(typeof gate.mayBeZeroOf === 'function' ? gate.mayBeZeroOf(metaCtx, rawReport) : []),
      ...(Array.isArray(rawReport?.mayBeZero) ? rawReport.mayBeZero : []),
    ];

    if (Array.isArray(rawReport?.warnings)) {
      for (const w of rawReport.warnings) {
        allWarnings.push({ gate: gate.name, ...(typeof w === 'string' ? { message: w } : w) });
      }
    }

    const blindWhy = evaluateBlindness(rawReport, checked, mayBeZero, findings);
    const note = typeof gate.noteOf === 'function' ? gate.noteOf(metaCtx, rawReport) : null;
    const state = blindWhy ? 'blind' : findings.length > 0 || rawReport?.ok === false ? 'found' : 'clean';
    const finalFindings =
      state === 'found' && findings.length === 0
        ? [{ gate: gate.name, code: 'GATE_FAILED', id: gate.name, frame: null, until: null, message: `${gate.name} returned ok: false`, measured: null, required: null }]
        : findings;

    resultsByName.set(
      gate.name,
      gateResult(gate.name, state, blindWhy ?? note, {
        checked: checked?.__invalid ? null : checked,
        findings: state === 'blind' ? [] : finalFindings,
        ms: round(Math.max(0, elapsedMs - poseMs)),
        posing: round(poseMs),
        report: rawReport,
      }),
    );
  }

  function runStandalone(gate, { restoreFirstFrameAfter = false } = {}) {
    currentPoseMs = 0;
    poseCallCount = 0;
    const visSnap = snapshotVis();
    const t0 = now();
    try {
      const rep = gate.run(makeGateCtx());
      const elapsed = now() - t0;
      totalPosingMs += currentPoseMs;
      finalizeGate(gate, rep, elapsed, currentPoseMs, null);
    } catch (err) {
      const elapsed = now() - t0;
      totalPosingMs += currentPoseMs;
      finalizeGate(gate, null, elapsed, currentPoseMs, err);
    } finally {
      restoreVis(visSnap);
      if (restoreFirstFrameAfter && poseCallCount > 0) {
        const tRestore = now();
        parsed.pose(firstFrame);
        totalPosingMs += now() - tRestore;
      }
    }
  }

  function runWatchedPhase(gateList) {
    const watchers = [];
    const standalone = [];
    let activeFrameWalk = false;
    const guardPose = (f) => {
      if (activeFrameWalk) forbidPoseInWatchFrame();
      return timedPose(f);
    };

    for (const gate of gateList) {
      if (typeof gate.watch === 'function') {
        const t0 = now();
        try {
          const w = gate.watch(makeGateCtx({ poseFn: guardPose, hideDirector: true }));
          const initMs = now() - t0;
          if (w && typeof w.frame === 'function' && typeof w.report === 'function') {
            watchers.push({ gate, watcher: w, ms: initMs, failed: null });
          } else {
            standalone.push(gate);
          }
        } catch (err) {
          finalizeGate(gate, null, now() - t0, 0, err);
        }
      } else {
        standalone.push(gate);
      }
    }

    if (watchers.length > 0) {
      const n = rawFrames.length;
      const needLoopExtend = parsed.loop && n > 1 && watchers.some((w) => w.watcher.loopExtend);
      const extra = needLoopExtend ? Math.min(n, Math.round(0.5 * parsed.fps)) : 0;
      const start = rawFrames[0];
      let lastPosedFrame = firstFrame;

      for (let k = 0; k < n + extra; k++) {
        const poseFrame = rawFrames[k % n];
        lastPosedFrame = poseFrame;
        const tPose = now();
        parsed.pose(poseFrame);
        totalPosingMs += now() - tPose;

        const visSnap = snapshotVis();
        for (const item of watchers) {
          if (item.failed) continue;
          if (k >= n && !item.watcher.loopExtend) continue;
          const logicalFrame = k < n ? rawFrames[k] : start + k;
          const t0 = now();
          activeFrameWalk = true;
          try {
            item.watcher.frame(logicalFrame);
          } catch (err) {
            item.failed = err;
          } finally {
            activeFrameWalk = false;
            restoreVis(visSnap);
          }
          item.ms += now() - t0;
        }
      }

      for (const item of watchers) {
        if (item.failed) {
          finalizeGate(item.gate, null, item.ms, 0, item.failed);
          continue;
        }
        currentPoseMs = 0;
        poseCallCount = 0;
        const visSnap = snapshotVis();
        const t0 = now();
        try {
          const rep = item.watcher.report();
          const repElapsed = now() - t0;
          totalPosingMs += currentPoseMs;
          finalizeGate(item.gate, rep, item.ms + repElapsed, currentPoseMs, null);
        } catch (err) {
          const repElapsed = now() - t0;
          totalPosingMs += currentPoseMs;
          finalizeGate(item.gate, null, item.ms + repElapsed, currentPoseMs, err);
        } finally {
          restoreVis(visSnap);
          if (poseCallCount > 0) {
            const tRestore = now();
            parsed.pose(lastPosedFrame);
            totalPosingMs += now() - tRestore;
          }
        }
      }
    }

    for (const gate of standalone) runStandalone(gate);
  }

  // 4. Bones: inside `restClothes()`
  if (applicable.bones.length > 0) {
    restClothes(allFiguresList, () => {
      runWatchedPhase(applicable.bones);
    });
  }

  // 5. Cloth: dressed walk, outside `restClothes()` — refuse if caller wrapped auditScene inside restClothes().
  if (applicable.cloth.length > 0) {
    assertClothesDraped(allFiguresList, 'auditScene');
    runWatchedPhase(applicable.cloth);
  }

  // 6. First frame: posed once, dressed — refuse if clothes are at rest; restore firstFrame if a gate re-poses.
  if (applicable['first frame'].length > 0) {
    assertClothesDraped(allFiguresList, 'auditScene');
    const tPose = now();
    parsed.pose(firstFrame);
    totalPosingMs += now() - tPose;
    const ordered = [
      ...applicable['first frame'].filter((g) => g.name !== 'purity'),
      ...applicable['first frame'].filter((g) => g.name === 'purity'),
    ];
    for (const gate of ordered) {
      runStandalone(gate, { restoreFirstFrameAfter: gate.name !== 'purity' });
    }
  }

  // ── Apply Exceptions, Expect, All-Away, All-Hidden, and Blindness ──────────
  const makeViolation = (gate, code, id, message, extra = {}) => ({
    gate, code, id, frame: null, until: null, message, measured: null, required: null, ...extra,
  });
  const viewW = baseCtx.width;
  const viewH = baseCtx.height;
  const activeExcList = excList.filter(
    (ex) =>
      ex.size === null ||
      (Number.isFinite(viewW) &&
        Number.isFinite(viewH) &&
        Math.abs(ex.size[0] - viewW) < 1e-6 &&
        Math.abs(ex.size[1] - viewH) < 1e-6),
  );
  const usedExc = activeExcList.map((ex) => ({ ex, count: 0, worstMeasured: null, worstDist: -1, required: null }));
  const violations = [];
  const gateEntries = [];
  let gatesRan = 0;

  if (allAway) {
    violations.push(makeViolation('scene', 'ALL_FIGURES_AWAY', away.join(', '), `all ${away.length} figure(s) are switched off in every frame (${away.join(', ')}); show at least one figure`, { measured: 0, required: away.length }));
  }
  if (allMeshesHidden) {
    violations.push(makeViolation('scene', 'ALL_MESHES_HIDDEN', parsed.root.name || 'scene', `all ${tags.meshes} mesh(es) in the scene are hidden in every frame; switch on at least one visible mesh`, { measured: 0, required: tags.meshes }));
  }

  for (const gate of gates) {
    const entry = resultsByName.get(gate.name);
    if (entry.state === 'blind') {
      violations.push(makeViolation(gate.name, 'GATE_BLIND', gate.name, `gate "${gate.name}" was blind: ${entry.why}`));
      gateEntries.push(entry);
      continue;
    }
    if (entry.state === 'not needed') {
      gateEntries.push(entry);
      continue;
    }

    gatesRan++;
    const kept = [];
    for (const f of entry.findings) {
      const idx = activeExcList.findIndex(
        (ex) => ex.gate === f.gate && ex.code === f.code && ex.id === f.id && withinMost(f.measured, f.required, ex.most),
      );
      if (idx >= 0) {
        const rec = usedExc[idx];
        rec.count++;
        const dist = distanceFromRequired(f.measured, f.required);
        if (rec.worstDist < 0 || dist > rec.worstDist) {
          rec.worstDist = dist;
          rec.worstMeasured = f.measured;
          rec.required = f.required;
        }
      } else {
        kept.push(f);
      }
    }

    violations.push(...kept);
    gateEntries.push({ ...entry, state: kept.length > 0 ? 'found' : 'clean', findings: kept });
  }

  const accepted = [];
  for (const rec of usedExc) {
    if (rec.count > 0) {
      accepted.push({
        gate: rec.ex.gate, code: rec.ex.code, id: rec.ex.id,
        measured: rec.worstMeasured, required: rec.required, most: rec.ex.most, count: rec.count, why: rec.ex.why,
      });
    } else {
      violations.push(makeViolation(
        rec.ex.gate, 'EXCEPTION_NOT_NEEDED', rec.ex.id,
        `exception for ${rec.ex.gate}/${rec.ex.code} on "${rec.ex.id}" was not needed; remove it from gateExceptions`,
        { forCode: rec.ex.code, required: rec.ex.most },
      ));
    }
  }

  for (const name of expect) {
    const entry = resultsByName.get(name);
    if (entry?.state === 'not needed') {
      violations.push(makeViolation(name, 'GATE_EXPECTED', name, `expected gate "${name}" did not run (${entry.why})`, { measured: 0, required: 1 }));
    }
  }

  const totalMs = round(now() - totalStart);
  return withChecked(
    {
      ok: violations.length === 0,
      violations,
      warnings: allWarnings,
      accepted,
      away,
      gates: gateEntries,
      ms: totalMs,
      posing: round(totalPosingMs),
    },
    { gates: gatesRan, frames: rawFrames.length },
    { name: 'auditScene' },
  );
}
