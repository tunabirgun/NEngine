/**
 * NEngine Media Interface Gates
 *
 * Checks that the frames a character works by agree with the object as modelled, on displays,
 * keyboards, books and writing tools. The general anchor audit knows the shape of a frame; these
 * gates compare its claims with the lit face, the caps, the paper and the tip.
 *
 *   SCREEN_INTERFACE  BACKWARDS, OFF_FACE, SIZE, SAGITTA, LUMINANCE
 *   KEY_INTERFACE     PITCH, SPACING, TRAVEL
 *   PAPER_INTERFACE   PAGE_MASS, THICKNESS
 *   TIP_INTERFACE     OFF_TIP, GRIP_REACH
 *
 * Reads the scene only. Metres, kilograms and cd/m^2.
 */

import { THREE } from '../core/three.js'
import { anchorAxis, anchorPoint, anchorsOf } from '../library/anchors.js'

export const MEDIA_VIOLATION_CODES = Object.freeze({
  screen: 'SCREEN_INTERFACE',
  keys: 'KEY_INTERFACE',
  paper: 'PAPER_INTERFACE',
  tip: 'TIP_INTERFACE',
})

export const MEDIA_LIMITS = Object.freeze({
  facing: 0.9, // cosine between the frame and the lit face
  faceGap: 0.002, // m between the frame's origin and the lit face
  sizeTolerance: 0.02, // share of the declared width, height and pitch
  sagittaSlack: 0.0015, // m
  luminance: Object.freeze([5, 4000]), // cd/m^2, from a dim monochrome panel to a highlight
  typingPitch: Object.freeze([0.0165, 0.0205]), // m; DIN 2111 gives 19 mm +/- 1 mm, notebooks run tighter
  keypadPitch: Object.freeze([0.006, 0.03]), // m
  typingTravel: Object.freeze([0.0005, 0.02]), // m
  keypadTravel: Object.freeze([0.0002, 0.006]), // m
  typingColumns: 10,
  pageMass: 0.12, // share of the mass that follows from leaves and grammage
  blockThickness: 0.2, // share of the thickness that follows from leaves and caliper
  tipGap: 0.001, // m
  gripReach: Object.freeze([0.018, 0.055]), // m from the tip to the tripod hold
})

const round = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n
const within = (v, [lo, hi], slack = 1e-9) => v >= lo - slack && v <= hi + slack

const _inverse = new THREE.Matrix4()
const _basis = new THREE.Matrix4()
const _p = new THREE.Vector3()
const _q = new THREE.Vector3()
const _r = new THREE.Vector3()
const _n = new THREE.Vector3()
const _x = new THREE.Vector3()
const _y = new THREE.Vector3()
const _z = new THREE.Vector3()

// World to frame coordinates, with the frame's own axes and metres.
function toFrame(frame) {
  _basis.makeBasis(anchorAxis(frame, 'x', _x), anchorAxis(frame, 'y', _y), anchorAxis(frame, 'z', _z))
  _basis.setPosition(anchorPoint(frame, _p))
  return _inverse.copy(_basis).invert()
}

function ownMeshes(obj, visit) {
  const walk = (o) => {
    if (o !== obj && o.userData.nx?.prop) return
    if (o.isMesh && o.geometry?.attributes?.position) visit(o)
    for (const child of o.children) walk(child)
  }
  walk(obj)
}

function checkScreen(obj, frame, scale, L, fail) {
  let face = null
  ownMeshes(obj, (o) => { if (o.name.endsWith('.screenFace')) face = o })
  if (!face) {
    fail('screen', 'OFF_FACE', null, 'a child mesh named <name>.screenFace', 'has a screen frame but no lit face', { action: 'add_face' })
    return
  }
  const pos = face.geometry.attributes.position
  const index = face.geometry.index
  // Area-weighted normal of the lit face, taken from its winding rather than stored normals.
  const sum = _n.set(0, 0, 0)
  for (let i = 0; i < index.count; i += 3) {
    _p.fromBufferAttribute(pos, index.getX(i)).applyMatrix4(face.matrixWorld)
    _q.fromBufferAttribute(pos, index.getX(i + 1)).applyMatrix4(face.matrixWorld).sub(_p)
    _r.fromBufferAttribute(pos, index.getX(i + 2)).applyMatrix4(face.matrixWorld).sub(_p)
    sum.add(_q.cross(_r))
  }
  const facing = sum.normalize().dot(anchorAxis(frame, 'z', _z))
  if (facing < L.facing) {
    fail('screen', 'BACKWARDS', round(facing), L.facing, 'has a screen frame that does not face the way its lit face does', { action: 'flip_frame' })
    return
  }
  const inverse = toFrame(frame)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, deep = 0, near = Infinity
  for (let i = 0; i < pos.count; i++) {
    _p.fromBufferAttribute(pos, i).applyMatrix4(face.matrixWorld).applyMatrix4(inverse)
    minX = Math.min(minX, _p.x); maxX = Math.max(maxX, _p.x)
    minY = Math.min(minY, _p.y); maxY = Math.max(maxY, _p.y)
    deep = Math.max(deep, -_p.z)
    near = Math.min(near, Math.hypot(_p.x, _p.y, _p.z))
  }
  if (near > L.faceGap * scale) fail('screen', 'OFF_FACE', round(near), round(L.faceGap * scale), `puts its screen frame ${round(near * 1000, 1)} mm from the lit face`, { action: 'move_frame' })
  const live = obj.userData.info?.display
  const whole = !live || live.raster >= 0.98
  if (whole) {
    // A tube that is switching off shows less than its face, so size is judged at full raster only.
    const size = [(maxX - minX) / scale, (maxY - minY) / scale]
    for (const [k, want] of [[0, frame.width], [1, frame.height]]) {
      if (Math.abs(size[k] / want - 1) > L.sizeTolerance) fail('screen', 'SIZE', round(size[k]), round(want), `lights ${round(size[k], 3)} m of a declared ${round(want, 3)} m`, { action: 'set_screen', width: round(size[0]), height: round(size[1]) })
    }
    const round2 = (frame.cornerRadius || 0) * 0.42 * 2 // rounded corners never reach the full depth
    if (Math.abs(deep / scale - frame.sagitta) > L.sagittaSlack + (frame.sagitta * round2) / Math.hypot(frame.width, frame.height) * 2) {
      fail('screen', 'SAGITTA', round(deep / scale, 5), round(frame.sagitta, 5), 'declares a curvature its face does not have', { action: 'set_screen', sagitta: round(deep / scale, 5) })
    }
  }
  if (!within(frame.luminance, L.luminance)) fail('screen', 'LUMINANCE', frame.luminance, L.luminance.slice(), `claims ${frame.luminance} cd/m^2`, { action: 'set_screen' })
}

function checkKeys(obj, frame, scale, L, fail) {
  if (frame.rows * frame.columns < 2) return
  const typing = frame.columns >= L.typingColumns
  const pitch = typing ? L.typingPitch : L.keypadPitch
  for (const k of ['keyPitch', 'rowPitch']) {
    if (!within(frame[k], pitch)) fail('keys', 'PITCH', round(frame[k], 5), pitch.slice(), `spaces its keys ${round(frame[k] * 1000, 1)} mm apart; fingers need ${pitch.map((v) => v * 1000).join(' to ')} mm`, { action: 'set_pitch', to: round(Math.min(pitch[1], Math.max(pitch[0], frame[k])), 5) })
  }
  const travel = typing ? L.typingTravel : L.keypadTravel
  if (!within(frame.travel, travel)) fail('keys', 'TRAVEL', round(frame.travel, 5), travel.slice(), `gives its keys ${round(frame.travel * 1000, 2)} mm of travel`, { action: 'set_travel' })
  const { keyPoint } = obj.userData.api || {}
  const rows = obj.userData.info?.keyboard?.rows
  if (!keyPoint || !rows) return
  // Two caps of one unit in the middle row and the one behind it show the real spacing.
  const row = Math.floor(rows.length / 2)
  const col = Math.min(2, rows[row] - 2)
  const across = keyPoint(row, col, _p).distanceTo(keyPoint(row, col + 1, _q)) / scale
  if (Math.abs(across / frame.keyPitch - 1) > L.sizeTolerance) fail('keys', 'SPACING', round(across, 5), round(frame.keyPitch, 5), 'declares a key pitch its caps do not have', { action: 'set_pitch', to: round(across, 5) })
  _basis.identity()
  const inverse = toFrame(frame)
  const z0 = keyPoint(row, col, _p).applyMatrix4(inverse).z
  const z1 = keyPoint(row - 1, col, _q).applyMatrix4(inverse).z
  if (Math.abs((z0 - z1) / scale / frame.rowPitch - 1) > 0.25) fail('keys', 'SPACING', round((z0 - z1) / scale, 5), round(frame.rowPitch, 5), 'declares a row pitch its caps do not have', { action: 'set_pitch', to: round((z0 - z1) / scale, 5) })
}

function checkPaper(obj, L, fail) {
  const { paper } = obj.userData.info || {}
  const body = obj.userData.nx.physics
  if (!paper || !body) return false
  const { leaves, leafWidth, leafHeight, grammage, caliper, cover = 0 } = paper
  const expected = leaves * leafWidth * leafHeight * grammage + cover
  if (Math.abs(body.mass / expected - 1) > L.pageMass) {
    fail('paper', 'PAGE_MASS', round(body.mass, 5), round(expected, 5), `weighs ${round(body.mass, 3)} kg, but ${leaves} leaves of ${round(grammage * 1000, 0)} g/m^2 and their cover weigh ${round(expected, 3)} kg`,
      { action: 'set_density', factor: round(expected / body.mass) })
  }
  if (leaves > 1 && body.bounds) {
    const block = leaves * caliper
    const across = Math.min(...[0, 1, 2].map((k) => body.bounds.max[k] - body.bounds.min[k]))
    if (across < block * (1 - L.blockThickness)) fail('paper', 'THICKNESS', round(across, 5), round(block, 5), `is ${round(across * 1000, 1)} mm thick, thinner than its own ${leaves} leaves`, { action: 'resize' })
  }
  return true
}

function checkTip(obj, scale, L, fail) {
  const { nib, axis } = obj.userData.anchors || {}
  const { tip } = obj.userData.info || {}
  if (!nib || !axis || !tip) return false
  _inverse.copy(axis.matrixWorld).invert()
  let front = Infinity
  ownMeshes(obj, (o) => {
    const pos = o.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) front = Math.min(front, _p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(_inverse).y)
  })
  const at = nib.getWorldPosition(_p).applyMatrix4(_inverse).y
  if (Math.abs(at - front) > L.tipGap) fail('tip', 'OFF_TIP', round(at - front, 5), L.tipGap, `marks its tip ${round(Math.abs(at - front) * 1000, 1)} mm from the end of the point`, { action: 'move_frame', by: round(front - at, 5) })
  const grip = anchorsOf(obj)?.grips?.[0]
  if (grip) {
    const reach = anchorPoint(grip, _q).distanceTo(nib.getWorldPosition(_p)) / scale
    if (!within(reach, L.gripReach)) fail('tip', 'GRIP_REACH', round(reach), L.gripReach.slice(), `is held ${round(reach * 1000, 0)} mm from its tip`, { action: 'move_frame' })
  }
  return true
}

/** Runs every gate on the tagged objects under `root`. */
export function auditMediaInterfaces(root, opts = {}) {
  const L = { ...MEDIA_LIMITS, ...opts }
  root.updateMatrixWorld(true)
  const violations = []
  const stats = { screens: 0, keyboards: 0, papers: 0, tips: 0 }
  root.traverseVisible((obj) => {
    const nx = obj.userData.nx
    if (!nx || (!nx.anchors && !nx.physics)) return
    const id = nx.prop?.id || nx.furniture?.id || obj.name || obj.uuid
    const scale = obj.getWorldScale(_x).y
    const fail = (gate, subcode, measured, required, message, suggestedFix) =>
      violations.push({ code: MEDIA_VIOLATION_CODES[gate], severity: 'hard', subcode, ids: [id], measured, required, message: `${id} ${message}`, suggestedFix: { id, ...suggestedFix } })
    if (nx.anchors?.screen) { stats.screens++; checkScreen(obj, nx.anchors.screen, scale, L, fail) }
    if (nx.anchors?.keyPlane) { stats.keyboards++; checkKeys(obj, nx.anchors.keyPlane, scale, L, fail) }
    if (checkPaper(obj, L, fail)) stats.papers++
    if (checkTip(obj, scale, L, fail)) stats.tips++
  })
  const counts = {}
  for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1
  return { ok: violations.length === 0, violations, counts, stats }
}
