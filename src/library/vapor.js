import * as T from '../core/three.js';
import { expose, seat, uid } from './common.js';

/**
 * A soft, expanding puff of vapour with a finite lifetime in seconds.
 * Move the group to its source, then sample setAge(secondsSinceEmission).
 * Negative ages and expired plumes are transparent. Distances are in metres.
 */
export function createVaporPlume(K, parent, opts = {}) {
  const {
    count = 11, lifetime = 4.1, stagger = .073, rise = .68, spread = .59,
    driftX = -.29, driftZ = -.25, opacity = .061, color = K.palette.ash,
  } = opts;
  if (!Number.isInteger(count) || count < 1 || count > 128 ||
      ![lifetime, stagger, rise, spread, driftX, driftZ, opacity].every(Number.isFinite) ||
      lifetime <= 0 || stagger < 0 || spread <= 0 || opacity < 0 || opacity > 1) {
    throw new RangeError('Invalid vapour plume dimensions, opacity or timing');
  }
  const group = seat(K.dynamic(parent, uid('VaporPlume', opts.name)), opts);
  const size = 96;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = x / size - .5;
      const b = y / size - .5;
      const radius = Math.max(0, 1 - 4 * (a * a + b * b));
      const ripple = .81 + .10 * Math.sin(17 * a + 7 * b) + .09 * Math.cos(31 * b - 12 * a);
      const offset = 4 * (x + y * size);
      pixels.fill(255, offset, offset + 3);
      pixels[offset + 3] = Math.round(255 * radius * radius * ripple);
    }
  }
  const map = new T.DataTexture(pixels, size, size);
  map.magFilter = map.minFilter = T.LinearFilter;
  map.needsUpdate = true;
  const sprites = Array.from({ length: count }, () => {
    const sprite = new T.Sprite(new T.SpriteMaterial({ map, color, transparent: true, depthWrite: false }));
    group.add(sprite);
    return sprite;
  });
  const duration = lifetime + (count - 1) * stagger;
  function setAge(age) {
    if (!Number.isFinite(age)) throw new TypeError('Expected a finite plume age');
    const active = age > 0 && age < duration;
    for (let i = 0; i < count; i++) {
      const sprite = sprites[i];
      const u = active ? T.MathUtils.clamp((age - i * stagger) / lifetime, 0, 1) : 0;
      const drift = Math.sin(u * Math.PI / 2);
      sprite.position.set(
        driftX * drift - .035 * Math.sin(i + 5 * u) * u,
        rise * u + .11 * u * Math.sin(1.65 * i + 4 * u),
        driftZ * drift - .12 * u * Math.cos(i * .65 + 3 * u),
      );
      const width = .046 + spread * drift;
      sprite.scale.set(width, width * (.72 + .19 * Math.cos(i)), 1);
      sprite.material.rotation = i * .45 + u * .6;
      sprite.material.opacity = opacity * T.MathUtils.smootherstep(u, 0, .095) *
        (1 - T.MathUtils.smootherstep(u, .24, 1));
      sprite.visible = sprite.material.opacity > 0;
    }
  }
  setAge(0);
  return expose(group, { setAge }, {}, { duration, count });
}
