/**
 * NEngine Library Common Helpers
 *
 * Shared utilities for the architectural, furniture, prop, and instrument catalogs:
 * construction-order-stable IDs, floor-datum seating, spatial solid bounds,
 * pure-setter API exposure, dynamic flags, and hand-grip anchors.
 */

let serial = 0;

/**
 * Resets the construction-order serial counter (useful for isolated unit tests).
 */
export function resetUidCounter() {
  serial = 0;
}

/**
 * Returns a deterministic, construction-order-stable identifier such as "ExecutiveDesk.3".
 */
export function uid(prefix, name) {
  return name || `${prefix}.${++serial}`;
}

/**
 * Positions a finished group in its parent's frame (floor datum y = 0, yaw about +Y).
 */
export function seat(group, { x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  group.position.set(x, y, z);
  group.rotation.y = yaw;
  return group;
}

/**
 * Axis-aligned solid descriptor for `tagFurniture`, defined from centre and extents.
 */
export function solidBox(name, cx, cy, cz, w, h, d) {
  return {
    name,
    min: [cx - w / 2, cy - h / 2, cz - d / 2],
    max: [cx + w / 2, cy + h / 2, cz + d / 2],
  };
}

/**
 * Axis-aligned solid descriptor for `tagFurniture`, defined from explicit min/max spans.
 */
export function solidSpan(name, x0, x1, y0, y1, z0, z1) {
  return {
    name,
    min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)],
    max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)],
  };
}

/**
 * Attaches pure mechanical setters, named anchors, and dimensional metadata onto a group
 * so callers access `group.userData.api`, `group.userData.anchors`, and `group.userData.info`.
 */
export function expose(group, api = {}, anchors = {}, info = {}) {
  group.userData.api = { ...(group.userData.api || {}), ...api };
  group.userData.anchors = { ...(group.userData.anchors || {}), ...anchors };
  group.userData.info = { ...(group.userData.info || {}), ...info };
  return group;
}

/**
 * Marks a prop subtree as dynamic (carried, lifted, or animated) so static batchers skip it.
 */
export function markDynamic(obj) {
  obj.userData.nxDynamic = true;
  return obj;
}

/**
 * Creates a named hand-grip anchor solved onto by character arm IK with the specified hand preset.
 */
export function gripAnchor(K, parent, name, x, y, z, handPose = 'handle_grip') {
  const o = K.anchor(parent, name, x, y, z);
  o.userData.grip = true;
  o.userData.handPose = handPose;
  return o;
}
