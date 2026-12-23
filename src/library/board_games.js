/**
 * NEngine Board Games
 *
 * A backgammon set: an open board with 24 points, thirty checkers and two dice. `characters.planBackgammon()` plays
 * on it.
 */

import * as T from '../core/three.js';
import { expose, markDynamic, seat, uid } from './common.js';

/** Pips to go of a checker on the bar. */
export const BACKGAMMON_BAR = 25;

/** Turns of a die that bring a number to the top. Opposite faces add up to seven. */
export const DIE_FACES = (() => {
  const Q = () => new T.Quaternion();
  const [X, Z] = [new T.Vector3(1, 0, 0), new T.Vector3(0, 0, 1)];
  const h = Math.PI / 2;
  return Object.freeze({ 1: Q(), 2: Q().setFromAxisAngle(X, -h), 3: Q().setFromAxisAngle(Z, h), 4: Q().setFromAxisAngle(Z, -h), 5: Q().setFromAxisAngle(X, h), 6: Q().setFromAxisAngle(X, Math.PI) });
})();

/** The number on top of a die with this turn against the board, and by how many radians it is from lying flat. */
export function readDie(quaternion) {
  const up = new T.Vector3(0, 1, 0).applyQuaternion(quaternion.clone().invert());
  let best = { number: 0, tilt: Infinity };
  for (const [n, q] of Object.entries(DIE_FACES)) {
    const tilt = up.angleTo(new T.Vector3(0, 1, 0).applyQuaternion(q.clone().invert()));
    if (tilt < best.tilt) best = { number: Number(n), tilt };
  }
  return best;
}

/**
 * Backgammon set. Origin in the middle of the board on the table, the points run along Z, player 0 sits at +Z and
 * player 1 at -Z.
 *
 * `checker` is the diameter of the checkers in metres (default 0.032); the board follows from it. The set has
 * `api.checker(i)` (0 to 14 of player 0, 15 to 29 of player 1), `api.die(n)` and `api.spot(player, pip, n, out)`:
 * the place of the `n`-th checker of a player on the point with `pip` pips to go (25: on the bar), the middle of its
 * underside in the frame of the board. `info` tells all sizes.
 */
export function createBackgammonSet(K, parent, opts = {}) {
  const { checker = 0.032, colors = ['#E8DCC2', '#4A2C20'] } = opts;
  if (!(checker >= 0.022 && checker <= 0.05)) throw new RangeError('createBackgammonSet: expected checkers of 22 to 50 mm');
  const g = markDynamic(seat(K.anchor(parent, uid('Backgammon', opts.name)), opts));
  const { name } = g;
  const R = checker / 2;
  const thick = 0.0085;
  const cube = 0.014;
  // Fingertips have to fit between a checker and the frame.
  const pitch = [checker + 0.004, checker + 0.001];
  const aside = 0.0115;
  const frame = 0.014;
  const bar = 0.040;
  const deck = 0.012;
  const rim = 0.022;
  const middle = 0.084;
  const half = 6 * pitch[0] + 2 * aside;
  const inner = 2 * (5 * pitch[1] + aside) + middle;
  const width = 2 * half + bar + 2 * frame;
  const depth = inner + 2 * frame;
  const wood = opts.woodMat ?? K.mat('#7A4E30', 0.62, 0.03);
  const field = opts.fieldMat ?? K.mat('#C9A878', 0.78, 0.02);
  const inlay = opts.inlayMats ?? [K.mat('#5A3524', 0.7, 0.02), K.mat('#A65B38', 0.7, 0.02)];
  K.boxOn(g, wood, 0, 0, 0, width, deck - 0.001, depth).name = `${name}.floor`;
  for (const s of [-1, 1]) {
    K.boxOn(g, field, s * (bar + half) / 2, deck - 0.001, 0, half, 0.001, inner).name = `${name}.field.${s < 0 ? 0 : 1}`;
    K.boxOn(g, wood, s * (width - frame) / 2, deck - 0.001, 0, frame, rim - deck + 0.001, depth).name = `${name}.frame.x${s}`;
    K.boxOn(g, wood, 0, deck - 0.001, s * (depth - frame) / 2, width - 2 * frame, rim - deck + 0.001, frame).name = `${name}.frame.z${s}`;
  }
  K.boxOn(g, wood, 0, deck - 0.001, 0, bar, rim - deck + 0.001, inner).name = `${name}.bar`;

  const column = (c) => (c < 6 ? -(bar / 2 + half) + aside + (c + 0.5) * pitch[0] : bar / 2 + aside + (c - 5.5) * pitch[0]);
  // The points: flat three-sided prisms, a hair above the field.
  const long = 5 * pitch[1] + 0.4 * R;
  for (const tone of [0, 1]) {
    const pos = [];
    const index = [];
    for (let c = 0; c < 12; c++) for (const s of [-1, 1]) {
      if ((c + (s > 0 ? 1 : 0)) % 2 !== tone) continue;
      const x = column(c);
      const [w, z0, z1] = [0.46 * pitch[0], (s * inner) / 2, s * (inner / 2 - long)];
      const first = pos.length / 3;
      for (const y of [deck + 0.0002, deck - 0.0005]) pos.push(x - s * w, y, z0, x + s * w, y, z0, x, y, z1);
      index.push(...[0, 1, 2, 5, 4, 3, 0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 2, 5, 0, 0, 5, 3].map((i) => i + first));
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setIndex(index);
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    K.mesh(g, flat, inlay[tone]).name = `${name}.points.${tone}`;
  }

  const spot = (player, pip, n = 0, out = [0, 0, 0]) => {
    const s = player ? -1 : 1;
    if (pip === BACKGAMMON_BAR) {
      out[0] = 0; out[1] = rim + Math.floor(n / 3) * thick; out[2] = s * (0.05 + (n % 3) * pitch[1]);
      return out;
    }
    if (!(pip >= 1 && pip <= 24)) throw new RangeError(`backgammon: there is no point ${pip}`);
    const far = pip > 12;
    out[0] = column(far ? pip - 13 : 12 - pip); // both home boards lie at +X
    out[1] = deck + Math.floor(n / 5) * thick;
    out[2] = (far ? -s : s) * (inner / 2 - aside - R - (n % 5) * pitch[1]);
    return out;
  };

  const tones = colors.map((c) => K.mat(c, 0.42, 0.03));
  const checkers = Array.from({ length: 30 }, (_, i) => {
    const m = markDynamic(K.anchor(g, `${name}.checker.${i}`));
    // A turned disc with a rounded edge and a shallow dish.
    K.lathe(m, tones[i < 15 ? 0 : 1], [[0, 0], [R - 0.0008, 0], [R, 0.0010], [R, thick - 0.0014], [R - 0.0012, thick], [0.66 * R, thick], [0.60 * R, thick - 0.0008], [0, thick - 0.0008]], 0, 0, 0, 28).name = `${m.name}.disc`;
    return m;
  });
  const bone = opts.diceMat ?? K.mat('#F1EADB', 0.35, 0.02);
  const ink = opts.pipMat ?? K.mat('#201B18', 0.6, 0);
  const o = 0.27 * cube;
  const eyes = { 1: [[0, 0]], 2: [[-o, -o], [o, o]], 3: [[-o, -o], [0, 0], [o, o]], 4: [[-o, -o], [o, o], [-o, o], [o, -o]], 5: [[-o, -o], [o, o], [-o, o], [o, -o], [0, 0]], 6: [[-o, -o], [o, o], [-o, o], [o, -o], [-o, 0], [o, 0]] };
  const dice = [0, 1].map((n) => {
    const d = markDynamic(K.anchor(g, `${name}.die.${n}`));
    K.roundedBox(d, bone, 0, 0, 0, cube, cube, cube, { radius: 0.0016 }).name = `${d.name}.cube`;
    for (const [number, list] of Object.entries(eyes)) {
      const back = DIE_FACES[number].clone().invert();
      for (const [a, b] of list) {
        const dot = K.egg(d, ink, 0, 0, 0, 0.0013, 0.0004, 0.0013, 8);
        dot.position.set(a, cube / 2, b).applyQuaternion(back);
        dot.quaternion.copy(back);
        dot.name = `${d.name}.eye`;
      }
    }
    return d;
  });
  dice.forEach((d, n) => d.position.set(bar / 2 + 0.06 + 0.04 * n, deck + cube / 2, 0.006 - 0.012 * n));
  return expose(g, { checker: (i) => checkers[i], die: (n) => dice[n], spot }, {}, {
    kind: 'backgammon', width, depth, inner, half, bar, frame, deck, rim, middle, pitch: Object.freeze(pitch), radius: R, thickness: thick, cube,
  });
}

export const BOARD_GAME_CATALOG = Object.freeze({ createBackgammonSet });
