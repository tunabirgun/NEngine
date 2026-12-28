# SPDX-License-Identifier: MIT
# Translated from src/library/burning.js. Do not edit.
import math
from ..js import (Obj, RangeError, at as js_at, div, fields, freeze_data, includes, index_of, is_finite, join, length,
    nil, rem, sort, text, truthy, undefined)

def clamp01(v):
    """NEngine Burning State of Smoking Articles, Matches & Lighters

    Everything here is a closed form of time and a declared list of events, so forward, reverse
    and shuffled evaluation agree and any frame can be sampled on its own. `planBurn` sorts and
    checks the events once; the `eval*` functions write into a state object and allocate nothing.

    Events, in seconds: `{ type, t, duration? }` with type
      light  flame at the foot; the coal takes hold over `duration`
      draw   one puff; the coal brightens and the article shortens faster
      tap    the loose ash falls
      stub   the coal is crushed out over `duration`

    Basis: free burning takes 33 to 48 mg/min and one puff 25 to 35 mg (Rice & Scherbak 1976), so
    at two puffs a minute the puffs account for 60% of the mass. Rates of advance come from trade
    smoking times per format and stay within 1 to 3 mm/min for cigars. Coal temperatures of 1000 to
    1170 K follow Baker (1974). Ash lengths are working values: no measurement was found.
    """
    return 0 if v < 0 else 1 if v > 1 else v

def smooth(u, *_):
    x = clamp01(u)
    return x * x * x * (x * (x * 6 - 15) + 10)

BURN_EVENTS = freeze_data(["light", "draw", "tap", "stub"])

# Constants shared by every burn plan. `rate` figures are metres per second of advance.
BURN_MODEL = freeze_data(Obj(freeShare=0.4,  # share of the mean advance without puffs, at the reference interval
referenceInterval=30,  # s between puffs at which `rate` holds
riseSeconds=0.35,  # coal response to a draw
fallSeconds=1.8,  # and after it
graceSeconds=90,  # unattended time before the coal starts to die
fadeSeconds=110, smoulderKelvin=1030, drawKelvin=1170, restGlow=0.17, ashShare=0.9,  # ash length left per length burned
ashKept=0.08,  # share of the column that survives a tap
))

# Longest ash column that still holds together, metres. Working values.
ASH_LIMITS = freeze_data(Obj(cigar=0.025, cigarette=0.013, pipe=0))

def planBurn(opts):
    """Checks and sorts a schedule. `burnable` (m) is the length that can be consumed, `rate` (m/s) the
    mean advance at the reference interval, `ashMax` (m) the longest stable ash column.
    """
    burnable, rate, ashMax, events, burnedAtStart, ashAtStart = fields(opts, burnable=undefined, rate=undefined,
        ashMax=undefined, events=[], burnedAtStart=0, ashAtStart=0)
    if ashMax is undefined:
        ashMax = ASH_LIMITS.cigar
    fn = "planBurn"
    if not burnable > 0 or not rate >= 0 or not ashMax >= 0:
        raise RangeError(f"{fn}: burnable, rate and ashMax must be positive")
    def fn_2(e):
        if not includes(BURN_EVENTS, e.type):
            raise RangeError(f"{fn}: unknown event \"{text(e.type)}\" (expected {join(BURN_EVENTS, ", ")})")
        if not is_finite(e.t):
            raise RangeError(f"{fn}: every event needs a finite time")
        duration = (0 if e.type == "tap" else 2.5 if e.type == "draw" else 6 if e.type == "light"
            else 1.2) if nil(e.duration) else e.duration
        if not duration >= 0:
            raise RangeError(f"{fn}: duration must be zero or more")
        return freeze_data(Obj(type=e.type, t=e.t, duration=duration))
    list_ = sort([fn_2(v) for v in events], lambda a, b: got if truthy(got := a.t - b.t) else index_of(BURN_EVENTS,
        a.type) - index_of(BURN_EVENTS, b.type))
    def of(type_, *_):
        return freeze_data([e for e in list_ if e.type == type_])
    lights = of("light")
    draws = of("draw")
    taps = of("tap")
    stubs = of("stub")
    for i in range(1, len(draws)):
        if draws[i].t < js_at(draws, i - 1).t + js_at(draws, i - 1).duration:
            raise RangeError(f"{fn}: draws at {text(js_at(draws, i - 1).t)} s and {text(draws[i].t)} s overlap")
    return freeze_data(Obj(burnable=burnable, rate=rate, ashMax=ashMax, burnedAtStart=burnedAtStart,
        ashAtStart=ashAtStart, lights=lights, draws=draws, taps=taps, start=lights[0].t if len(lights) else -math.inf,
        stub=stubs[0] if len(stubs) else None, free=rate * BURN_MODEL.freeShare, perDraw=rate * (1
        - BURN_MODEL.freeShare) * BURN_MODEL.referenceInterval))

def createBurnState():
    return Obj(lit=0, burned=0, ash=0, fallen=0, glow=0, kelvin=BURN_MODEL.smoulderKelvin, smoke=0, drawing=0, stub=0)

# Seconds of full-strength smouldering inside an unattended gap of `gap` seconds.
def smouldered(gap):
    g, f = BURN_MODEL.graceSeconds, BURN_MODEL.fadeSeconds
    return max(0, gap) if gap <= g else g + f * (1 - math.exp(div(-(gap - g), f)))

# Length consumed at time `t`, before clamping to the burnable length.
def consumed(plan, t):
    until = min(t, plan.stub.t) if plan.stub else t
    if not until > plan.start:
        return plan.burnedAtStart
    from_ = 0 if plan.start == -math.inf else plan.start
    last = from_
    held = 0
    drawn = 0
    for i in range(length(plan.draws)):
        d = plan.draws[i]
        if d.t >= until:
            break
        if d.t + d.duration < from_:
            continue
        held += smouldered(d.t - last)
        inside = min(until, d.t + d.duration) - d.t
        held += inside
        drawn += smooth(inside / d.duration) if d.duration > 0 else 1
        last = d.t + inside
    held += smouldered(until - last)
    return min(plan.burnable, plan.burnedAtStart + plan.free * held + plan.perDraw * drawn)

# Part of a column that still holds together.
def settle(plan=undefined, v=undefined, *_):
    return rem(v, plan.ashMax) if plan.ashMax > 0 else 0

def evalBurn(plan, t, out=None):
    """State at time `t` seconds:
      lit      0..1, how far the coal has taken hold
      burned   m consumed           ash    m of the column still attached
      fallen   m of column dropped  glow   0..1 brightness, 1 at the height of a draw
      kelvin   coal temperature     smoke  0..1 strength of the sidestream
      drawing  0..1 while a puff is taken       stub  0..1 crushed
    """
    s = out or createBurnState()
    M = BURN_MODEL
    first = plan.lights[0]
    s.lit = 1 if plan.start == -math.inf else smooth((t - first.t) / max(1e-6, first.duration)) if first else 0
    s.stub = smooth((t - plan.stub.t) / max(1e-6, plan.stub.duration)) if plan.stub else 0
    s.burned = consumed(plan, t)

    # Each tap leaves a rim of ash; an overlong column breaks off by itself.
    column = plan.ashAtStart
    from_ = plan.burnedAtStart
    i = 0
    while i < length(plan.taps) and plan.taps[i].t <= t:
        at = consumed(plan, plan.taps[i].t)
        column = settle(plan, column + (at - from_) * M.ashShare) * M.ashKept
        from_ = at
        i += 1
    s.ash = settle(plan, column + (s.burned - from_) * M.ashShare) * (1 - s.stub)
    s.fallen = max(0, (s.burned - plan.burnedAtStart) * M.ashShare + plan.ashAtStart - s.ash)

    idleFrom = first.t + first.duration if first else 0
    cool = 1
    s.drawing = 0
    for i in range(length(plan.draws)):
        d = plan.draws[i]
        if d.t > t:
            break
        inside = min(t, d.t + d.duration) - d.t
        after = max(0, t - d.t - d.duration)
        c = (1 - math.exp(div(-inside, M.riseSeconds))) * math.exp(div(-after, M.fallSeconds))
        cool *= 1 - c
        if after < 0.3:
            s.drawing = smooth(inside / 0.25) * (1 - smooth(after / 0.3))
        idleFrom = d.t + d.duration
    idle = max(0, t - idleFrom - M.graceSeconds)
    alive = math.exp(div(-idle, M.fadeSeconds)) * s.lit * (1 - s.stub)
    s.glow = alive * (M.restGlow + (1 - M.restGlow) * (1 - cool))
    s.kelvin = M.smoulderKelvin + (M.drawKelvin - M.smoulderKelvin) * (1 - cool) * alive
    # The sidestream thins while air is drawn through, and a crushed stub trails a last wisp.
    last = math.exp(-(t - plan.stub.t) / 3) * 0.7 if plan.stub and t > plan.stub.t else 1
    s.smoke = math.exp(div(-idle, M.fadeSeconds)) * s.lit * (1 - 0.6 * s.drawing) * last
    return s

def burnRate(plan, t0, t1):
    """Mean advance in metres per second between two times."""
    return div(consumed(plan, t1) - consumed(plan, t0), t1 - t0)

# ── Matches and lighters ─────────────────────────────────────────────────────
# Match timings in seconds: strike and flare after recorded gestures, burn speed assumed.
MATCH_MODEL = freeze_data(Obj(strike=0.3, flare=0.5, flareGain=1.55, burnSpeed=0.0016, dieSeconds=0.09,
    wispSeconds=1.6))

def createMatchState():
    return Obj(flame=0, flare=0, burned=0, ember=0, smoke=0)

def evalMatch(opts, t, out=None):
    """Match struck at `struck` and shaken out at `out` seconds. `flame` is 1 for a settled flame and
    up to `flareGain` in the first half second; `burned` is the charred length in metres.
    """
    struck, shaken = fields(opts, struck=undefined, out=math.inf)
    s = out or createMatchState()
    M = MATCH_MODEL
    lit = struck + M.strike * 0.8
    age = t - lit
    live = 0 if age <= 0 else clamp01(age / 0.05)
    dead = math.exp(div(-(t - shaken), M.dieSeconds)) if t > shaken else 1
    flare = 0 if age <= 0 else math.exp(-((age - 0.14) / 0.16) ** 2)
    s.flare = flare * dead
    s.flame = live * dead * (1 + (M.flareGain - 1) * flare - 0.45 * math.exp(-((age - 0.42) / 0.14) ** 2))
    s.burned = 0 if age <= 0 else M.burnSpeed * max(0, min(t, shaken) - lit)
    s.ember = 0 if age <= 0 else math.exp(-(t - shaken) / 0.7) if t > shaken else 1
    s.smoke = smooth((t - shaken) / 0.12) * math.exp(div(-(t - shaken), M.wispSeconds)) if t > shaken else flare * 0.8
    return s

LIGHTER_MODEL = freeze_data(Obj(lidSeconds=0.25, flickSeconds=0.2, riseSeconds=0.12))

def createLighterState():
    return Obj(lid=0, wheel=0, flame=0, spark=0)

def evalLighter(opts, t, out=None):
    """Lighter opened at `open`, flicked at `flick` and closed at `close` seconds. `lid` and `wheel`
    are 0..1 travel, `flame` 0..1 height.
    """
    open, flick, close = fields(opts, open=undefined, flick=undefined, close=math.inf)
    s = out or createLighterState()
    M = LIGHTER_MODEL
    s.lid = smooth(div(t - open, M.lidSeconds)) * (1 - smooth(div(t - close, M.lidSeconds)))
    s.wheel = smooth(div(t - flick, M.flickSeconds))
    age = t - flick - M.flickSeconds * 0.7
    s.spark = 1 - abs(age - 0.03) / 0.06 if age > -0.03 and age < 0.09 else 0
    # The closing lid snuffs the flame before it is fully shut.
    s.flame = smooth(div(age, M.riseSeconds)) * (1 - smooth((t - close - 0.08) / 0.08))
    return s

