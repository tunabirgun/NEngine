/**
 * NEngine Burning State of Smoking Articles, Matches & Lighters
 *
 * Everything here is a closed form of time and a declared list of events, so forward, reverse
 * and shuffled evaluation agree and any frame can be sampled on its own. `planBurn` sorts and
 * checks the events once; the `eval*` functions write into a state object and allocate nothing.
 *
 * Events, in seconds: `{ type, t, duration? }` with type
 *   light  flame at the foot; the coal takes hold over `duration`
 *   draw   one puff; the coal brightens and the article shortens faster
 *   tap    the loose ash falls
 *   stub   the coal is crushed out over `duration`
 *
 * Basis: free burning takes 33 to 48 mg/min and one puff 25 to 35 mg (Rice & Scherbak 1976), so
 * at two puffs a minute the puffs account for 60% of the mass. Rates of advance come from trade
 * smoking times per format and stay within 1 to 3 mm/min for cigars. Coal temperatures of 1000 to
 * 1170 K follow Baker (1974). Ash lengths are working values: no measurement was found.
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (u) => { const x = clamp01(u); return x * x * x * (x * (x * 6 - 15) + 10); };

export const BURN_EVENTS = Object.freeze(['light', 'draw', 'tap', 'stub']);

/** Constants shared by every burn plan. `rate` figures are metres per second of advance. */
export const BURN_MODEL = Object.freeze({
  freeShare: 0.4, // share of the mean advance without puffs, at the reference interval
  referenceInterval: 30, // s between puffs at which `rate` holds
  riseSeconds: 0.35, // coal response to a draw
  fallSeconds: 1.8, // and after it
  graceSeconds: 90, // unattended time before the coal starts to die
  fadeSeconds: 110,
  smoulderKelvin: 1030,
  drawKelvin: 1170,
  restGlow: 0.17,
  ashShare: 0.9, // ash length left per length burned
  ashKept: 0.08, // share of the column that survives a tap
});

/** Longest ash column that still holds together, metres. Working values. */
export const ASH_LIMITS = Object.freeze({ cigar: 0.025, cigarette: 0.013, pipe: 0 });

/**
 * Checks and sorts a schedule. `burnable` (m) is the length that can be consumed, `rate` (m/s) the
 * mean advance at the reference interval, `ashMax` (m) the longest stable ash column.
 */
export function planBurn({ burnable, rate, ashMax = ASH_LIMITS.cigar, events = [], burnedAtStart = 0, ashAtStart = 0 }) {
  const fn = 'planBurn';
  if (!(burnable > 0) || !(rate >= 0) || !(ashMax >= 0)) throw new RangeError(`${fn}: burnable, rate and ashMax must be positive`);
  const list = events.map((e) => {
    if (!BURN_EVENTS.includes(e.type)) throw new RangeError(`${fn}: unknown event "${e.type}" (expected ${BURN_EVENTS.join(', ')})`);
    if (!Number.isFinite(e.t)) throw new RangeError(`${fn}: every event needs a finite time`);
    const duration = e.duration ?? (e.type === 'tap' ? 0 : e.type === 'draw' ? 2.5 : e.type === 'light' ? 6 : 1.2);
    if (!(duration >= 0)) throw new RangeError(`${fn}: duration must be zero or more`);
    return Object.freeze({ type: e.type, t: e.t, duration });
  }).sort((a, b) => a.t - b.t || BURN_EVENTS.indexOf(a.type) - BURN_EVENTS.indexOf(b.type));
  const of = (type) => Object.freeze(list.filter((e) => e.type === type));
  const lights = of('light'), draws = of('draw'), taps = of('tap'), stubs = of('stub');
  for (let i = 1; i < draws.length; i++) {
    if (draws[i].t < draws[i - 1].t + draws[i - 1].duration) throw new RangeError(`${fn}: draws at ${draws[i - 1].t} s and ${draws[i].t} s overlap`);
  }
  return Object.freeze({
    burnable, rate, ashMax, burnedAtStart, ashAtStart, lights, draws, taps,
    start: lights.length ? lights[0].t : -Infinity,
    stub: stubs.length ? stubs[0] : null,
    free: rate * BURN_MODEL.freeShare,
    perDraw: rate * (1 - BURN_MODEL.freeShare) * BURN_MODEL.referenceInterval,
  });
}

export const createBurnState = () => ({
  lit: 0, burned: 0, ash: 0, fallen: 0, glow: 0, kelvin: BURN_MODEL.smoulderKelvin, smoke: 0, drawing: 0, stub: 0,
});

// Seconds of full-strength smouldering inside an unattended gap of `gap` seconds.
function smouldered(gap) {
  const { graceSeconds: g, fadeSeconds: f } = BURN_MODEL;
  return gap <= g ? Math.max(0, gap) : g + f * (1 - Math.exp(-(gap - g) / f));
}

// Length consumed at time `t`, before clamping to the burnable length.
function consumed(plan, t) {
  const until = plan.stub ? Math.min(t, plan.stub.t) : t;
  if (!(until > plan.start)) return plan.burnedAtStart;
  const from = plan.start === -Infinity ? 0 : plan.start;
  let last = from, held = 0, drawn = 0;
  for (let i = 0; i < plan.draws.length; i++) {
    const d = plan.draws[i];
    if (d.t >= until) break;
    if (d.t + d.duration < from) continue;
    held += smouldered(d.t - last);
    const inside = Math.min(until, d.t + d.duration) - d.t;
    held += inside;
    drawn += d.duration > 0 ? smooth(inside / d.duration) : 1;
    last = d.t + inside;
  }
  held += smouldered(until - last);
  return Math.min(plan.burnable, plan.burnedAtStart + plan.free * held + plan.perDraw * drawn);
}

// Part of a column that still holds together.
const settle = (plan, v) => (plan.ashMax > 0 ? v % plan.ashMax : 0);

/**
 * State at time `t` seconds:
 *   lit      0..1, how far the coal has taken hold
 *   burned   m consumed           ash    m of the column still attached
 *   fallen   m of column dropped  glow   0..1 brightness, 1 at the height of a draw
 *   kelvin   coal temperature     smoke  0..1 strength of the sidestream
 *   drawing  0..1 while a puff is taken       stub  0..1 crushed
 */
export function evalBurn(plan, t, out = null) {
  const s = out || createBurnState();
  const M = BURN_MODEL;
  const first = plan.lights[0];
  s.lit = plan.start === -Infinity ? 1 : first ? smooth((t - first.t) / Math.max(1e-6, first.duration)) : 0;
  s.stub = plan.stub ? smooth((t - plan.stub.t) / Math.max(1e-6, plan.stub.duration)) : 0;
  s.burned = consumed(plan, t);

  // Each tap leaves a rim of ash; an overlong column breaks off by itself.
  let column = plan.ashAtStart, from = plan.burnedAtStart;
  for (let i = 0; i < plan.taps.length && plan.taps[i].t <= t; i++) {
    const at = consumed(plan, plan.taps[i].t);
    column = settle(plan, column + (at - from) * M.ashShare) * M.ashKept;
    from = at;
  }
  s.ash = settle(plan, column + (s.burned - from) * M.ashShare) * (1 - s.stub);
  s.fallen = Math.max(0, (s.burned - plan.burnedAtStart) * M.ashShare + plan.ashAtStart - s.ash);

  let idleFrom = first ? first.t + first.duration : 0;
  let cool = 1;
  s.drawing = 0;
  for (let i = 0; i < plan.draws.length; i++) {
    const d = plan.draws[i];
    if (d.t > t) break;
    const inside = Math.min(t, d.t + d.duration) - d.t;
    const after = Math.max(0, t - d.t - d.duration);
    const c = (1 - Math.exp(-inside / M.riseSeconds)) * Math.exp(-after / M.fallSeconds);
    cool *= 1 - c;
    if (after < 0.3) s.drawing = smooth(inside / 0.25) * (1 - smooth(after / 0.3));
    idleFrom = d.t + d.duration;
  }
  const idle = Math.max(0, t - idleFrom - M.graceSeconds);
  const alive = Math.exp(-idle / M.fadeSeconds) * s.lit * (1 - s.stub);
  s.glow = alive * (M.restGlow + (1 - M.restGlow) * (1 - cool));
  s.kelvin = M.smoulderKelvin + (M.drawKelvin - M.smoulderKelvin) * (1 - cool) * alive;
  // The sidestream thins while air is drawn through, and a crushed stub trails a last wisp.
  const last = plan.stub && t > plan.stub.t ? Math.exp(-(t - plan.stub.t) / 3) * 0.7 : 1;
  s.smoke = Math.exp(-idle / M.fadeSeconds) * s.lit * (1 - 0.6 * s.drawing) * last;
  return s;
}

/** Mean advance in metres per second between two times. */
export const burnRate = (plan, t0, t1) => (consumed(plan, t1) - consumed(plan, t0)) / (t1 - t0);

// ── Matches and lighters ─────────────────────────────────────────────────────

/** Match timings in seconds: strike and flare after recorded gestures, burn speed assumed. */
export const MATCH_MODEL = Object.freeze({ strike: 0.3, flare: 0.5, flareGain: 1.55, burnSpeed: 0.0016, dieSeconds: 0.09, wispSeconds: 1.6 });

export const createMatchState = () => ({ flame: 0, flare: 0, burned: 0, ember: 0, smoke: 0 });

/**
 * Match struck at `struck` and shaken out at `out` seconds. `flame` is 1 for a settled flame and
 * up to `flareGain` in the first half second; `burned` is the charred length in metres.
 */
export function evalMatch({ struck, out: shaken = Infinity }, t, out = null) {
  const s = out || createMatchState(), M = MATCH_MODEL;
  const lit = struck + M.strike * 0.8, age = t - lit;
  const live = age <= 0 ? 0 : clamp01(age / 0.05);
  const dead = t > shaken ? Math.exp(-(t - shaken) / M.dieSeconds) : 1;
  const flare = age <= 0 ? 0 : Math.exp(-(((age - 0.14) / 0.16) ** 2));
  s.flare = flare * dead;
  s.flame = live * dead * (1 + (M.flareGain - 1) * flare - 0.45 * Math.exp(-(((age - 0.42) / 0.14) ** 2)));
  s.burned = age <= 0 ? 0 : M.burnSpeed * Math.max(0, Math.min(t, shaken) - lit);
  s.ember = age <= 0 ? 0 : t > shaken ? Math.exp(-(t - shaken) / 0.7) : 1;
  s.smoke = t > shaken ? smooth((t - shaken) / 0.12) * Math.exp(-(t - shaken) / M.wispSeconds) : flare * 0.8;
  return s;
}

export const LIGHTER_MODEL = Object.freeze({ lidSeconds: 0.25, flickSeconds: 0.2, riseSeconds: 0.12 });
export const createLighterState = () => ({ lid: 0, wheel: 0, flame: 0, spark: 0 });

/**
 * Lighter opened at `open`, flicked at `flick` and closed at `close` seconds. `lid` and `wheel`
 * are 0..1 travel, `flame` 0..1 height.
 */
export function evalLighter({ open, flick, close = Infinity }, t, out = null) {
  const s = out || createLighterState(), M = LIGHTER_MODEL;
  s.lid = smooth((t - open) / M.lidSeconds) * (1 - smooth((t - close) / M.lidSeconds));
  s.wheel = smooth((t - flick) / M.flickSeconds);
  const age = t - flick - M.flickSeconds * 0.7;
  s.spark = age > -0.03 && age < 0.09 ? 1 - Math.abs(age - 0.03) / 0.06 : 0;
  // The closing lid snuffs the flame before it is fully shut.
  s.flame = smooth(age / M.riseSeconds) * (1 - smooth((t - close - 0.08) / 0.08));
  return s;
}
