/**
 * NEngine Life Audit (Pure CPU)
 *
 * Finds people who turn into statues between two actions, plans in which people move in step or repeat
 * themselves, small actions that disturb a talk, and loops that do not close. A rest is no fault, whatever its
 * length; a body without breath, look or shift of weight is.
 */

import { SMALL_ACTIONS } from '../characters/daily_life.js';
import { TALK_LIMITS } from './talk_audit.js';

/** V: seen in films of unposed people. E: own estimate. */
export const LIFE_LIMITS = Object.freeze({
  deadSeconds: { value: 2, from: 'V: within two seconds a resting body has breathed, looked or shifted' },
  deadAngle: { value: 0.15, from: 'E: deg of head and trunk' },
  deadWay: { value: 0.0012, from: 'E: m of shoulders and hands' },
  inStep: { value: 0.3, from: 'E: s between two people who begin an action' },
  sameTogether: { value: 2, from: 'E: s between two people who begin the same action' },
  seenShare: { value: 0.02, from: 'E: way of face, hand or foot within a second as a share of the picture height; people who moved less looked frozen to a viewer of stills and of a small picture' },
  seenWay: { value: 0.046, from: 'E: m of face, hand or foot within a second on the stage; equals 0.02 of the picture height in the close demo (halfHeight 1.14 m) and keeps wide shots from marking living people still' },
  quietSeconds: { value: 6, from: 'E: s without such movement that are reported; a long rest may be meant, so it is a hint and no fault' },
  joinStep: { value: 0.004, from: 'E: m that a hand or face may step at the join beyond the steps beside it' },
});
const limit = (name) => LIFE_LIMITS[name].value;

const spread = (rows, f) => {
  let low = null;
  let high = null;
  for (const r of rows) {
    const p = f(r);
    if (!low) { low = [...p]; high = [...p]; continue; }
    for (let k = 0; k < p.length; k++) {
      if (p[k] < low[k]) low[k] = p[k];
      if (p[k] > high[k]) high[k] = p[k];
    }
  }
  return Math.max(...high.map((x, k) => x - low[k]));
};

/**
 * `recording` comes from `recordTalk()` and has to cover the whole loop, `life` from `planLife()`. Returns
 * `{ ok, violations, warnings, checked, still, quiet }`; `still` is the longest stretch without visible movement of every person,
 * in seconds. `catalog` holds the own actions that were passed to `planLife()`.
 *
 * With `project` and `height` (see `auditTalk()`) it also measures what a viewer can see: `quiet` lists the
 * stretches `{ who, from, until }` in which face, hands and feet of a person hardly move in the picture, whatever
 * the plan says, and `warnings` names those of six seconds and more. Pass `quiet` to `lifeTable()`.
 */
export function auditLife(recording, life, { catalog = {}, project = null, height = null } = {}) {
  if (project && !((height ??= project.height) > 0)) {
    throw new RangeError('auditLife: project needs a positive picture height');
  }
  const { rows: all, fps, start } = recording;
  const actions = { ...SMALL_ACTIONS, ...catalog };
  const round = Number.isFinite(life.loop);
  const end = round ? life.loop : life.until;
  const violations = [];
  const still = {};
  const quiet = [];
  const warnings = [];
  const checked = { people: 0, frames: recording.end - start + 1, windows: 0, seconds: 0, actions: 0, joins: 0 };
  const add = (code, who, at, value, max, message) => violations.push({ code, who, at, value, limit: max, message: `${who}: ${message}` });
  const mod = (x) => ((x % end) + end) % end;
  const apart = (a, b) => (round ? Math.min(mod(a - b), mod(b - a)) : Math.abs(a - b));

  for (const [who, spans] of Object.entries(life.spans)) {
    const rows = all[who];
    if (rows?.length) {
      checked.people++;
      const n = Math.round(limit('deadSeconds') * fps);
      let run = 0;
      let longest = 0;
      let from = 0;
      for (let k = 0; k + n <= rows.length; k += Math.round(fps / 4)) {
        const w = rows.slice(k, k + n);
        checked.windows++;
        const dead = spread(w, (r) => [...r.head, ...r.chest]) < limit('deadAngle')
          && spread(w, (r) => [...r.hands[0].shoulder, ...r.hands[1].shoulder, ...r.hands[0].palm, ...r.hands[1].palm]) < limit('deadWay');
        run = dead ? run + 1 : 0;
        if (run && run + n / Math.round(fps / 4) > longest) {
          longest = run + n / Math.round(fps / 4);
          from = k - (run - 1) * Math.round(fps / 4);
        }
      }
      still[who] = longest ? (longest - 1) * Math.round(fps / 4) / fps : 0;
      if (longest) add('DEAD_SPELL', who, (start + from) / fps, still[who], limit('deadSeconds'), `does not move at all for ${still[who].toFixed(1)} s from ${((start + from) / fps).toFixed(1)} s on`);
      if (project) {
        const p = rows.map((r) => [r.face, ...r.palms, ...r.ankles].map((q) => project(q).slice(0, 2)));
        const hop = Math.round(fps / 4);
        const floor = TALK_LIMITS.faceShare.value * height;
        const cap = limit('seenShare') * height;
        const hasScale = typeof project.perMetre === 'function';
        let open = null;
        const close = (k) => {
          if (open != null && k - open >= limit('quietSeconds') * fps) {
            const span = { who, from: (start + open) / fps, until: (start + k) / fps };
            quiet.push(span);
            warnings.push({ code: 'LOOKS_STILL', who, at: span.from, value: span.until - span.from, limit: limit('quietSeconds'), message: `${who}: hardly moves in the picture from ${span.from.toFixed(1)} to ${span.until.toFixed(1)} s` });
          }
          open = null;
        };
        for (let k = 0; k + fps <= p.length; k += hop) {
          let most = 0;
          for (let c = 0; c < 5; c++) {
            let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
            for (let j = k; j < k + fps; j++) {
              const [x, y] = p[j][c];
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              if (y > y1) y1 = y;
            }
            most = Math.max(most, Math.hypot(x1 - x0, y1 - y0));
          }
          const need = hasScale
            ? Math.max(floor, Math.min(cap, limit('seenWay') * project.perMetre(rows[k + (fps >> 1)].face)))
            : Math.max(floor, cap);
          checked.seconds++;
          if (most < need) open ??= k;
          else close(k + fps - hop);
        }
        close(p.length);
      }
      if (round && rows.length >= Math.round(end * fps)) {
        checked.joins++;
        const last = Math.round(end * fps) - 1;
        const step = (a, b, f) => Math.hypot(...f(rows[b]).map((x, k) => x - f(rows[a])[k]));
        for (const [name, f] of [['face', (r) => r.face], ['right hand', (r) => r.palms[0]], ['left hand', (r) => r.palms[1]]]) {
          const over = step(last, 0, f) - Math.max(step(last - 1, last, f), step(0, 1, f));
          if (over > limit('joinStep')) add('JOIN_JUMPS', who, end, over, limit('joinStep'), `${name} jumps ${(1000 * over).toFixed(0)} mm at the join of the loop`);
        }
      }
    }
    const own = spans.filter((s) => s.kind === 'action').sort((a, b) => a.from - b.from);
    checked.actions += own.length;
    if (!own.length && !spans.some((s) => s.kind === 'busy' || s.kind === 'talk')) add('NO_LIFE', who, 0, 0, 1, 'has nothing to do in the whole scene');
    const choice = new Set(own.map((s) => s.name)).size;
    own.forEach((s, i) => {
      const next = own[i + 1] ?? (round && own.length > 1 ? own[0] : null);
      if (next && next.name === s.name && choice > 1) add('SAME_AGAIN', who, next.from, 0, 1, `does "${s.name}" twice in a row, at ${s.from.toFixed(1)} and ${next.from.toFixed(1)} s`);
      for (const other of spans) {
        if (other.kind !== 'talk' && other.kind !== 'busy' && !(other.kind === 'listen' && !actions[s.name]?.listening)) continue;
        const meets = (round ? [0, end, -end] : [0]).some((d) => s.from + d < other.until && s.until + d > other.from);
        if (meets) add('TALK_DISTURBED', who, s.from, 0, 0, `does "${s.name}" at ${s.from.toFixed(1)} s during ${other.kind} "${other.name}"`);
      }
    });
  }
  const begun = Object.entries(life.spans).flatMap(([who, spans]) => spans.filter((s) => s.kind === 'action').map((s) => ({ who, ...s })));
  begun.forEach((a, i) => begun.slice(i + 1).forEach((b) => {
    if (a.who === b.who) return;
    const d = apart(a.from, b.from);
    if (a.name === b.name && d < limit('sameTogether')) add('IN_STEP', a.who, a.from, d, limit('sameTogether'), `and ${b.who} both begin "${a.name}" at ${a.from.toFixed(1)} s`);
    else if (d < limit('inStep')) add('IN_STEP', a.who, a.from, d, limit('inStep'), `and ${b.who} begin to move together at ${a.from.toFixed(1)} s`);
  }));
  const people = Object.keys(life.spans).length;
  if (!people || checked.people < people || !checked.windows) add('NOTHING_CHECKED', '-', null, checked.people, people, `movement of ${checked.people} of ${people} people was checked over ${checked.windows} windows`);
  return { ok: violations.length === 0, violations, warnings, checked, still, quiet };
}

