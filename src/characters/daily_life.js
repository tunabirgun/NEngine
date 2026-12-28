/**
 * NEngine Daily Life
 *
 * Plans the small things people do while nothing is asked of them, so that a scene goes on before, during and
 * after a talk and across the join of a loop. The plan is a list of `actions` for `createTalk()`: the same
 * smooth moves, the same breath, gaze and trunk, over any seated or standing pose.
 *
 * - Every person has an own choice of actions, an own pace and an own order. Nobody does the same thing twice
 *   in a row, and two people do not start the same thing together.
 * - A rest is part of life and has no upper limit. In a longer one the person shifts the weight, looks
 *   somewhere or breathes out, at times that follow no beat.
 * - Talk goes first: a speaker does nothing else, and a listener keeps looking and only moves a hand or the trunk.
 *
 * Times are seconds, angles degrees, places as in `talking.js`. Hand 0 is the right hand.
 */

import { clamp, hash01, hashSeed, lerp } from '../core/math.js';

const at = (r, a, b) => lerp(a, b, r);

/** Smooth step from 0 to 1 over `[start, start + take]`. */
function step(t, start, take) {
  const u = clamp((t - start) / take, 0, 1);
  return u * u * u * (10 + u * (6 * u - 15));
}

/**
 * Small actions without an object. `make({ t, side, r })` returns the parts of a talk action that begins at `t`;
 * `side` is the hand that does it, `r(k)` a repeatable number from 0 to 1. `takes` is the longest time from the
 * first to the last movement. `listening`: may be done while listening, since the face stays with the speaker.
 * `quiet`: hardly seen in a wide shot, so two of them never follow each other.
 */
export const SMALL_ACTIONS = Object.freeze({
  look_about: {
    takes: 4.2, hands: 0, posture: 'any', listening: false,
    make({ t, r }) {
      const way = r(1) < 0.5 ? -1 : 1;
      const far = at(r(2), 16, 34);
      const stay = at(r(3), 0.7, 1.9);
      return {
        head: [{ kind: 'set', from: t, until: t + 0.8 + stay, take: at(r(4), 0.6, 0.9), yaw: way * far, pitch: at(r(5), -5, 6), roll: way * at(r(6), -3, 3) }],
        body: [{ from: t + 0.05, until: t + 0.9 + stay, take: 0.95, back: 1.2, twist: way * far * 0.22, tilt: at(r(7), -1.5, 1.5) }],
      };
    },
  },
  shift_weight: {
    takes: 4.6, hands: 0, posture: 'any', listening: true, quiet: true,
    make({ t, r }) {
      const way = r(1) < 0.5 ? -1 : 1;
      const stay = at(r(2), 1.0, 2.4);
      return { body: [{ from: t, until: t + 0.9 + stay, take: at(r(3), 0.9, 1.3), back: 1.3, tilt: way * at(r(4), 2.2, 4.2), lean: at(r(5), -2.5, 2.5), twist: way * at(r(6), -2, 3) }] };
    },
  },
  breathe_out: {
    takes: 3.4, hands: 0, posture: 'any', listening: true, quiet: true,
    make: ({ t, r }) => ({
      breath: [[t + 0.6, at(r(1), 0.7, 1.1)], [t + 1.0, -at(r(2), 0.8, 1.3)]],
      body: [{ from: t + 0.8, until: t + 1.6, take: 0.7, back: 1.4, lean: at(r(3), 1.5, 3.5) }],
    }),
  },
  lay_hand_anew: {
    takes: 2.6, hands: 1, posture: 'any', listening: true,
    make({ t, side, r }) {
      const lift = at(r(1), 0.045, 0.08);
      return { hands: { [side]: [
        { start: t, take: at(r(2), 0.65, 0.85), in: 'home', to: [at(r(3), 0.02, 0.05), lift, at(r(4), 0, 0.05)], shape: 'loose', palm: 40, kind: 'preparation' },
        { to: 'home', start: t + at(r(5), 0.75, 1.2), take: at(r(6), 0.9, 1.15) },
      ] } };
    },
  },
  look_at_wrist: {
    takes: 4.4, hands: 1, posture: 'any', listening: false,
    make({ t, side, r }) {
      const stay = at(r(1), 0.7, 1.3);
      const inwards = side ? 1 : -1;
      return {
        hands: { [side]: [
          { start: t, take: at(r(2), 0.85, 1.05), to: [-0.01, at(r(3), -0.20, -0.14), 0.35], shape: 'loose', palm: 14, elbow: 0.22, kind: 'preparation', speed: 'soft', stay: true, self: true },
          { to: 'home', start: t + 1.05 + stay, take: 1.15 },
        ] },
        head: [{ kind: 'set', from: t + 0.25, until: t + 1.1 + stay, take: 0.6, pitch: 20, yaw: inwards * 5, roll: inwards * -3 }],
        body: [{ from: t + 0.05, until: t + 1.1 + stay, take: 0.8, lean: 2.5 }],
      };
    },
  },
  smooth_front: {
    takes: 4.6, hands: 1, posture: 'standing', listening: true,
    make({ t, side, r }) {
      // Palm skims cleanly down the front of the garment on the hand's own side without crossing the forearm into the chest.
      const down = t + at(r(1), 0.95, 1.1);
      return {
        hands: { [side]: [
          { start: t, take: at(r(2), 0.95, 1.1), to: [-0.125, -0.20, 0.125], shape: 'flat_rest', palm: 96, elbow: 0.54, wrist: 6, arc: [0.06, 0, 0.10], kind: 'preparation', speed: 'soft', stay: true, self: true, calm: true },
          { start: down, take: at(r(3), 1.0, 1.25), to: [-0.115, at(r(4), -0.39, -0.36), 0.132], shape: 'flat_rest', palm: 96, elbow: 0.54, wrist: 6, arc: [0, 0, 0], kind: 'preparation', speed: 'even', stay: true, self: true, calm: true },
          { to: 'home', start: down + at(r(5), 1.15, 1.35), take: 1.15, arc: [0.08, 0, 0.11] },
        ] },
        head: [{ kind: 'set', from: t + 0.5, until: down + 1.0, take: 0.6, pitch: 12 }],
      };
    },
  },
  touch_chin: {
    takes: 4.8, hands: 1, posture: 'any', listening: true,
    make({ t, side, r }) {
      const stay = at(r(1), 0.7, 1.5);
      const way = side ? 1 : -1;
      return {
        hands: { [side]: [
          { start: t, take: at(r(2), 1.0, 1.2), in: 'head', to: [0.058, -0.152, 0.158], shape: 'cupped', palm: 118, elbow: 0.42, arc: [0.06, 0, 0.14], kind: 'preparation', speed: 'soft', stay: true, self: true, calm: true },
          { to: 'home', start: t + 1.15 + stay, take: 1.2, arc: [0.06, 0, 0.12] },
        ] },
        // The head leans to the hand and moves on while it is there.
        head: [{ kind: 'set', from: t + 0.5, until: t + 1.2, take: 0.7, roll: way * at(r(3), 2, 4), pitch: 3 }, { kind: 'set', from: t + 1.25, until: t + 1.2 + stay, take: 0.8, yaw: -way * at(r(4), 4, 7) }],
      };
    },
  },
  tap_knee: {
    takes: 3.0, hands: 1, posture: 'seated', listening: true,
    make({ t, side, r }) {
      const up = at(r(1), 0.035, 0.055);
      const second = t + at(r(2), 0.62, 0.85);
      return { hands: { [side]: [
        { start: t, take: 0.34, in: 'home', to: [0.008, up, 0.012], shape: 'relaxed', palm: 12, kind: 'preparation', arc: [0, 0, 0], calm: true },
        { start: t + 0.30, take: 0.26, in: 'home', to: [0, 0.004, 0], shape: 'relaxed', palm: 12, kind: 'preparation', speed: 'even', arc: [0, 0, 0], calm: true },
        { start: second, take: 0.36, in: 'home', to: [0.004, 0.7 * up, 0.006], shape: 'relaxed', palm: 12, kind: 'preparation', arc: [0, 0, 0], calm: true },
        { to: 'home', start: second + 0.32, take: 0.42, arc: [0, 0, 0] },
      ] }, nods: [[t + 0.5, 4]] };
    },
  },
  rub_knee: {
    takes: 4.4, hands: 1, posture: 'seated', listening: true,
    make({ t, side, r }) {
      // Forward over the knee and back, twice, the second time shorter.
      const far = at(r(1), 0.085, 0.11);
      const lay = { in: 'home', shape: 'rest_flat', palm: 4, kind: 'preparation', speed: 'even', arc: [0, 0.006, 0], stay: true, calm: true };
      const second = t + at(r(2), 1.5, 1.75);
      return {
        hands: { [side]: [
          { ...lay, start: t, take: 0.95, to: [0, -0.002, far], speed: 'soft' },
          { ...lay, start: t + 0.86, take: at(r(3), 0.62, 0.72), to: [0.006, 0.006, -0.02] },
          { ...lay, start: second, take: 0.8, to: [-0.004, -0.001, 0.7 * far], speed: 'soft' },
          { to: 'home', start: second + 0.8, take: 1.1, arc: [0, 0.01, 0] },
        ] },
        body: [{ from: t, until: t + 2.4, take: 0.7, back: 1.2, lean: at(r(4), 7, 10), twist: (side ? -1 : 1) * 3 }],
        head: [{ kind: 'set', from: t + 0.05, until: t + 2.2, take: 0.6, pitch: 10, yaw: (side ? 1 : -1) * 6 }],
      };
    },
  },
  stretch_legs: {
    takes: 6.2, hands: 0, posture: 'seated', listening: true,
    make({ t, r }) {
      // One foot after the other goes forward onto its heel, stays there and comes back, while the trunk leans back.
      const far = at(r(1), 0.15, 0.20);
      const first = r(2) < 0.5 ? 0 : 1;
      const stay = at(r(3), 1.3, 2.2);
      const legs = [[first, t + 0.1, t + 1.5 + stay + 0.7], [1 - first, t + 0.75, t + 1.5 + stay]];
      return {
        body: [{ from: t, until: t + 1.6 + stay, take: 1.1, back: 1.3, lean: -at(r(4), 7, 10), tilt: at(r(5), -2, 2) }],
        breath: [[t + 0.7, 0.9], [t + 1.5, -0.8]],
        adjust(pose, figure, now) {
          const { yaw } = pose.root;
          for (const [i, out, back] of legs) {
            const w = step(now, out, 0.9) - step(now, back, 1.0);
            const lift = Math.sin(Math.PI * step(now, out, 0.9)) + Math.sin(Math.PI * step(now, back, 1.0));
            const foot = pose.feet[i];
            const way = (i === first ? far : 0.8 * far) * figure.scale * w;
            foot.pos[0] += way * Math.sin(yaw);
            foot.pos[1] += 0.022 * figure.scale * Math.max(0, lift);
            foot.pos[2] += way * Math.cos(yaw);
            foot.pitch = (foot.pitch || 0) - 0.30 * w;
            if (lift > 1e-6) foot.planted = false;
            const h = pose.hands[i];
            if (h && !h.grip && (w > 1e-6 || lift > 1e-6)) {
              const side = i ? 1 : -1;
              const cs = Math.cos(yaw);
              const sn = Math.sin(yaw);
              const liftPos = Math.max(0, lift);
              const out = side * (0.016 * w + 0.010 * liftPos) * figure.scale;
              const back = (-0.036 * w - 0.014 * liftPos) * figure.scale;
              h.pos[0] += out * cs + back * sn;
              h.pos[1] += (0.026 * w + 0.020 * liftPos) * figure.scale;
              h.pos[2] += -out * sn + back * cs;
            }
          }
        },
      };
    },
  },
  pick_lint: {
    takes: 5.2, hands: 1, posture: 'seated', listening: false,
    make({ t, side, r }) {
      // Thumb and finger to the other sleeve, a short pull, and off with it to the side.
      const y = at(r(1), -0.33, -0.29);
      const pull = t + at(r(2), 1.5, 1.8);
      const inwards = side ? -1 : 1;
      const hand = { shape: 'pinch', palm: 34, elbow: 0.28, kind: 'preparation', stay: true, self: true, calm: true };
      return {
        hands: { [side]: [
          { ...hand, start: t, take: 1.05, to: [-0.26, y, 0.275], arc: [0.05, 0, 0.08], speed: 'soft' },
          { ...hand, start: pull, take: 0.4, to: [-0.22, y + 0.06, 0.30], speed: 'even' },
          { ...hand, start: pull + 0.5, take: 0.62, to: [0.13, -0.27, 0.30], shape: 'loose', palm: 58, speed: 'soft' },
          { to: 'home', start: pull + 1.2, take: 1.05 },
        ] },
        head: [{ kind: 'set', from: t + 0.2, until: pull + 0.7, take: 0.7, pitch: 24, yaw: inwards * 20 }],
        body: [{ from: t + 0.1, until: pull + 0.6, take: 0.9, lean: 4, twist: inwards * 5 }],
      };
    },
  },
  sit_up: {
    takes: 4.2, hands: 0, posture: 'seated', listening: false,
    make({ t, r }) {
      const stay = at(r(1), 0.8, 2.0);
      return { breath: [[t + 0.5, 1.1]], body: [{ from: t, until: t + 0.9 + stay, take: 0.9, back: 1.4, lean: -at(r(2), 5, 8), tilt: at(r(3), -2, 2) }] };
    },
  },
});

/** Actions that carry a long rest: no hand, nothing to see at first glance. */
const QUIET = ['shift_weight', 'breathe_out', 'look_about'];

/** When the hands of a line are back home. */
const handsHome = (hands) => Math.max(0, ...Object.values(hands ?? {}).map((moves) => moves.at(-1).start + 1.1 * (moves.at(-1).take ?? 0.85)));

const mod = (x, n) => (Number.isFinite(n) ? ((x % n) + n) % n : x);

/**
 * Plans the life of everybody over `[0, loop)`, or over `[0, until]` when the scene does not loop.
 *
 * `people`: `{ who: { does, posture, busy, hands, rest, pace, seed, own } }`
 *   `does`     names from `SMALL_ACTIONS` or `own`; default everything that fits the posture
 *   `posture`  'standing' (default) or 'seated'
 *   `busy`     `[[from, until, what]]`, times of work, walking or absence that are planned elsewhere
 *   `hands`    `[true, true]`, which hand is free for small actions
 *   `rest`     `[shortest, longest]` pause between two actions, default `[0.8, 5]`; any length is allowed
 *   `own`      `{ name: { takes, hands, posture, listening, make } }`, actions of this person alone
 * `words` and `lines` (`[{ line, who, to }]`, as in the score of a talk) tell who speaks and who listens.
 *
 * Returns `{ actions, spans, loop, until }`. Pass `actions` to `createTalk()`; `spans` lists for every person
 * what happens when: `{ kind: 'talk' | 'listen' | 'busy' | 'action' | 'rest', name, from, until }`.
 */
export function planLife({ people, words = null, lines = [], loop = Infinity, until = loop }) {
  if (!Number.isFinite(until) || !(until > 0)) throw new RangeError('Expected a loop or an end in seconds');
  const round = Number.isFinite(loop);
  const actions = [];
  const spans = {};
  const begun = [];
  const apart = (a, b) => (round ? Math.min(mod(a - b, loop), mod(b - a, loop)) : Math.abs(a - b));
  // Whether [a, b] and [c, d] meet, on the circle of the loop.
  const meets = (a, b, c, d) => (round ? mod(c - a, loop) < b - a || mod(a - c, loop) < d - c : a < d && c < b);

  for (const [who, person] of Object.entries(people)) {
    const { posture = 'standing', busy = [], hands = [true, true], rest = [0.8, 5], pace = 1, own = {} } = person;
    if (posture !== 'standing' && posture !== 'seated') throw new RangeError(`${who}: unknown posture "${posture}"`);
    if (!(rest[0] >= 0) || !(rest[1] >= rest[0])) throw new RangeError(`${who}: expected rest as [shortest, longest]`);
    const catalog = { ...SMALL_ACTIONS, ...own };
    const free = hands.filter(Boolean).length;
    const fits = (name) => catalog[name].hands <= free && (catalog[name].posture === 'any' || catalog[name].posture === posture);
    const does = person.does ?? Object.keys(catalog).filter(fits);
    for (const name of does) {
      if (!catalog[name]) throw new RangeError(`${who}: unknown action "${name}"`);
      if (!fits(name)) throw new RangeError(`${who}: "${name}" does not fit the posture or the free hands`);
    }
    const mixed = does.some((name) => !catalog[name].quiet);
    const seed = person.seed ?? hashSeed(who);
    const mine = busy.map(([from, end, what = 'busy']) => ({ kind: 'busy', name: what, from, until: end }));
    for (const e of lines) {
      const [first, last] = words.span(e.line);
      if ((e.who ?? words.lines[e.line].speaker) === who) mine.push({ kind: 'talk', name: e.line, from: first - 0.75, until: Math.max(last + 0.9, handsHome(e.hands)) });
      else if ([].concat(e.to ?? []).includes(who)) mine.push({ kind: 'listen', name: e.line, from: first - 0.2, until: last + 0.7 });
    }
    const planned = [];
    let n = 0;
    let t = round ? hash01(seed, 1) * loop : at(hash01(seed, 1), 0.2, rest[0] + 0.5);
    const end = round ? t + loop : until;
    const recent = [];
    while (t < end) {
      const draw = (k) => hash01(seed, 1000 + 97 * n + k);
      n++;
      const pause = at(draw(0) ** 1.4, rest[0], rest[1]) / pace;
      // Something quiet carries a long pause.
      const wanted = pause > 3.4 && draw(1) < 0.6 ? QUIET.filter((q) => does.includes(q)) : does;
      const listening = mine.some((s) => s.kind === 'listen' && meets(t, t + 1.5, s.from, s.until));
      // What does not fit in before the first action of the next round, or before the end, stays out.
      const room = end - t - (round && planned.length ? 0.3 : 0);
      if (!does.some((name) => catalog[name].takes <= room)) break;
      const open = (list) => list.filter((name) => catalog[name].takes <= room && !recent.includes(name) && (!listening || catalog[name].listening) && !(mixed && catalog[name].quiet && catalog[recent.at(-1)]?.quiet) && !begun.some((b) => b.name === name && b.who !== who && apart(b.at, mod(t, loop)) < 2.5));
      const list = open(wanted).length ? open(wanted) : open(does);
      if (!list.length) { t += 0.35; continue; }
      const name = list[Math.floor(draw(2) * list.length) % list.length];
      const { takes } = catalog[name];
      const last = t + takes;
      const clash = mine.some((s) => (s.kind !== 'listen' || !catalog[name].listening) && meets(t, last, s.from, s.until));
      if (clash || begun.some((b) => apart(b.at, mod(t, loop)) < 0.35)) { t += 0.3; continue; }
      const side = hands[0] && hands[1] ? (draw(3) < 0.55 ? 0 : 1) : hands[0] ? 0 : 1;
      const from = mod(t, loop);
      const parts = catalog[name].make({ t: from, side, r: (k) => draw(10 + k), who });
      actions.push({ who, label: `${who} ${name} at ${from.toFixed(2)} s`, from, until: from + takes, ...parts });
      planned.push({ kind: 'action', name, from, until: from + takes });
      begun.push({ who, name, at: from });
      recent.push(name);
      while (recent.length > Math.min(2, does.length - 1)) recent.shift();
      t = last + pause;
    }
    // The round does not end with what it begins with.
    if (round && planned.length > 2 && planned.at(-1).name === planned[0].name) {
      planned.pop();
      actions.pop();
      begun.pop();
    }
    mine.push(...planned);
    spans[who] = Object.freeze(withRests(mine, round ? loop : until, round).map(Object.freeze));
  }
  return Object.freeze({ actions, spans: Object.freeze(spans), loop, until });
}

/** Fills what lies between the spans of a person with rests, in order of time. */
function withRests(list, end, round) {
  const cuts = [];
  for (const s of list) {
    if (round && s.from < 0) cuts.push([s.from + end, end], [0, s.until]);
    else if (round && s.until > end) cuts.push([s.from, end], [0, s.until - end]);
    else cuts.push([Math.max(0, s.from), Math.min(end, s.until)]);
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const rests = [];
  let t = 0;
  for (const [a, b] of cuts) {
    if (a > t + 0.05) rests.push({ kind: 'rest', name: 'rest', from: t, until: a });
    t = Math.max(t, b);
  }
  if (t < end - 0.05) rests.push({ kind: 'rest', name: 'rest', from: t, until: end });
  return [...list, ...rests].sort((a, b) => a.from - b.from);
}

/**
 * Who does what in every stretch of `every` seconds, as rows and as a Markdown table. `empty` lists the stretches
 * in which nothing at all is planned for a person, or in which what is planned cannot be seen: look at them in the
 * picture. They are allowed to be rests. `quiet` comes from `auditLife()`.
 */
export function lifeTable(life, { every = 5, quiet = [] } = {}) {
  const end = Number.isFinite(life.loop) ? life.loop : life.until;
  const starts = Array.from({ length: Math.ceil(end / every - 1e-9) }, (_, i) => i * every);
  const empty = [];
  const rows = Object.fromEntries(Object.entries(life.spans).map(([who, spans]) => [who, starts.map((a) => {
    const b = Math.min(end, a + every);
    const here = spans.filter((s) => s.kind !== 'rest' && [0, end, -end].some((d) => (d === 0 || Number.isFinite(life.loop)) && s.from + d < b && s.until + d > a));
    const unseen = quiet.some((q) => q.who === who && q.from <= a + 0.1 * every && q.until >= b - 0.1 * every);
    if (!here.length || unseen) empty.push({ who, from: a, until: b });
    const text = here.map((s) => (s.kind === 'talk' ? `says ${s.name}` : s.kind === 'listen' ? `hears ${s.name}` : s.name.replaceAll('_', ' '))).join(', ');
    return text && unseen ? `(not seen: ${text})` : text;
  })]));
  const names = Object.keys(rows);
  const text = [`| From | ${names.join(' | ')} |`, `| ---: |${names.map(() => ' :--- |').join('')}`, ...starts.map((a, i) => `| ${a} s | ${names.map((k) => rows[k][i] || '(rest)').join(' | ')} |`)].join('\n');
  return { every, starts, rows, empty, text };
}
