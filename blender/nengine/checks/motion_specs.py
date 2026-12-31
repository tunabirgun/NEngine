# SPDX-License-Identifier: GPL-3.0-or-later
"""Motion tolerances, contact specifications, findings and merged report ranges."""
from __future__ import annotations

from dataclasses import dataclass, field
import math
import re
from typing import Any, Callable, Sequence

import bpy
import numpy as np


# ── Constants & NEngine Tolerances ───────────────────────────────────────────

REPORT_TEXT_NAME = "Check Motion"
SCENE_REPORT_PROP = "ne_motion_check"
SCENE_CONFIG_PROP = "ne_motion_check_config"

WILDCARD_RE = re.compile(r"[*?]")

# Engine axes conversion: Blender (X, Y, Z) -> Engine (X, Z, -Y) via p_bl @ C
C_BL_TO_ENG = np.array(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)), dtype=np.float64)

# NEngine anatomical tolerances (metres at 1.72 m reference height, scaled linearly by figure height).
BODY_LIMITS_M = {
    "default": 0.004,
    "other_person": 0.004,
    "thigh_thigh": 0.006,
    "thigh_shin": 0.012,
    "forearm_upper": 0.012,
    "cloth_layer": 0.001,
    "hand_held": 0.003,
    "seat_cushion": 0.010,
    "seat_hard": 0.004,
}

# Half-thickness table (metres at 1.72 m) for swept between-frame step sizing.
PART_HALF_THICKNESS_M = {
    "hand": 0.010,
    "wrist": 0.016,
    "forearm": 0.020,
    "elbow": 0.022,
    "upper": 0.025,
    "shoulder": 0.030,
    "foot": 0.020,
    "ankle": 0.020,
    "toe": 0.014,
    "shoe": 0.020,
    "shin": 0.028,
    "knee": 0.030,
    "thigh": 0.035,
    "hip": 0.045,
    "hips": 0.050,
    "pelvis": 0.050,
    "lumbar": 0.050,
    "thoracic": 0.050,
    "garment": 0.010,
    "sleeve": 0.014,
    "trouser": 0.018,
    "head": 0.030,
    "neck": 0.030,
    "cervical": 0.030,
}

LIMB_BONES = (
    "thighR", "thighL", "shinR", "shinL",
    "upperR", "upperL", "forearmR", "forearmL",
)
ACCEL_JOINTS = (
    "hips", "thoracic", "head",
    "kneeR", "kneeL", "ankleR", "ankleL",
    "elbowR", "elbowL", "handR", "handL",
)
HAND_BONES = ("handR", "handL", "wristR", "wristL")

GROUND_KINDS = frozenset({'arch_floor_bay', 'arch_stair', 'parquet', 'terrain_field', 'cobblestone_paving', 'street_paving'})
GROUND_NAME = re.compile(r'(?:^|[ ._/\-])(?:floor|ground|terrain|stairs?|staircase|ramp|paving|street)'
                         r'(?:[ ._\-](?:bay|plane|slab|mesh|surface))?(?:[ ._\-]?\d+)*$', re.I)
DYNAMIC_MOD_TYPES = frozenset({
    "ARMATURE", "MESH_CACHE", "MESH_SEQUENCE_CACHE", "NODES", "CLOTH",
    "SOFT_BODY", "COLLISION", "FLUID", "WAVE", "DISPLACE", "CAST",
    "HOOK", "LATTICE", "CURVE", "SIMPLE_DEFORM", "SHRINKWRAP",
})

DEFAULT_SUPPORT_GAPS_M = {
    "grip": 0.006,
    "support": 0.004,
    "seat": 0.006,
    "kneel": 0.006,
    "handover": 0.008,
    "foot_support": 0.003,
}


# ── Input Specification Dataclasses ──────────────────────────────────────────

def _validate_no_wildcard(label: str, value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")
    if WILDCARD_RE.search(value):
        raise ValueError(f"{label} ({value!r}) must not contain wildcards")
    return value.strip()


@dataclass
class IntentionalContact:
    """Explicit permission for named surfaces to contact within a window and tolerance."""
    subject: str
    part: str
    target: str
    target_part: str | None = None
    start_frame: float | None = None
    end_frame: float | None = None
    depth_limit_m: float = 0.004
    clearance_m: float = 0.0
    reason: str = ""

    def __post_init__(self) -> None:
        self.subject = _validate_no_wildcard("IntentionalContact.subject", self.subject)
        self.part = _validate_no_wildcard("IntentionalContact.part", self.part)
        self.target = _validate_no_wildcard("IntentionalContact.target", self.target)
        if self.target_part is not None:
            self.target_part = _validate_no_wildcard("IntentionalContact.target_part", self.target_part)
        if not math.isfinite(self.depth_limit_m) or self.depth_limit_m < 0.0:
            raise ValueError("IntentionalContact.depth_limit_m must be finite and >= 0")
        if not math.isfinite(self.clearance_m) or self.clearance_m < 0.0:
            raise ValueError("IntentionalContact.clearance_m must be finite and >= 0")
        if self.start_frame is not None and self.end_frame is not None and self.start_frame > self.end_frame:
            raise ValueError(f"IntentionalContact window start ({self.start_frame}) > end ({self.end_frame})")

    @classmethod
    def coerce(cls, raw: "IntentionalContact | dict[str, Any]") -> "IntentionalContact":
        if isinstance(raw, cls):
            return raw
        if isinstance(raw, dict):
            return cls(**raw)
        raise TypeError(f"Expected IntentionalContact or dict, got {type(raw).__name__}")

    def active_at(self, frame: float) -> bool:
        if self.start_frame is not None and frame < self.start_frame - 1e-6:
            return False
        if self.end_frame is not None and frame > self.end_frame + 1e-6:
            return False
        return True

    def matches_pair(self, owner_a: str, part_a: str, owner_b: str, part_b: str) -> bool:
        def _one_way(oa: str, pa: str, ob: str, pb: str) -> bool:
            if oa != self.subject or pa != self.part:
                return False
            if ob != self.target:
                return False
            if self.target_part is not None and pb != self.target_part:
                return False
            return True

        return _one_way(owner_a, part_a, owner_b, part_b) or _one_way(owner_b, part_b, owner_a, part_a)


@dataclass
class ClearanceRule:
    """Required minimum separation between two named objects/parts."""
    subject: str
    target: str
    min_clearance_m: float
    part: str | None = None
    target_part: str | None = None
    start_frame: float | None = None
    end_frame: float | None = None
    reason: str = ""

    def __post_init__(self) -> None:
        self.subject = _validate_no_wildcard("ClearanceRule.subject", self.subject)
        self.target = _validate_no_wildcard("ClearanceRule.target", self.target)
        if self.part is not None:
            self.part = _validate_no_wildcard("ClearanceRule.part", self.part)
        if self.target_part is not None:
            self.target_part = _validate_no_wildcard("ClearanceRule.target_part", self.target_part)
        if not math.isfinite(self.min_clearance_m) or self.min_clearance_m <= 0.0:
            raise ValueError("ClearanceRule.min_clearance_m must be finite and > 0")
        if self.start_frame is not None and self.end_frame is not None and self.start_frame > self.end_frame:
            raise ValueError(f"ClearanceRule window start ({self.start_frame}) > end ({self.end_frame})")

    @classmethod
    def coerce(cls, raw: "ClearanceRule | dict[str, Any]") -> "ClearanceRule":
        if isinstance(raw, cls):
            return raw
        if isinstance(raw, dict):
            return cls(**raw)
        raise TypeError(f"Expected ClearanceRule or dict, got {type(raw).__name__}")

    def active_at(self, frame: float) -> bool:
        if self.start_frame is not None and frame < self.start_frame - 1e-6:
            return False
        if self.end_frame is not None and frame > self.end_frame + 1e-6:
            return False
        return True

    def matches_pair(self, owner_a: str, part_a: str, owner_b: str, part_b: str) -> bool:
        def _one_way(oa: str, pa: str, ob: str, pb: str) -> bool:
            if oa != self.subject or ob != self.target:
                return False
            if self.part is not None and pa != self.part:
                return False
            if self.target_part is not None and pb != self.target_part:
                return False
            return True

        return _one_way(owner_a, part_a, owner_b, part_b) or _one_way(owner_b, part_b, owner_a, part_a)


@dataclass
class SupportContactSpec:
    """Expected contact over a frame window. A prop riding a rigid support uses
    max_slip_m for total drift since contact. A hand grip uses metres per frame.
    """
    kind: str  # 'grip' | 'support' | 'seat' | 'kneel' | 'handover' | 'foot_support'
    subject: str
    target: str
    part: str | None = None
    target_part: str | None = None
    start_frame: float | None = None
    end_frame: float | None = None
    max_gap_m: float | None = None
    max_slip_m: float | None = None
    max_penetration_m: float | None = None
    label: str = ""

    def __post_init__(self) -> None:
        if self.kind not in DEFAULT_SUPPORT_GAPS_M:
            raise ValueError(f"SupportContactSpec.kind must be one of {sorted(DEFAULT_SUPPORT_GAPS_M)}, got {self.kind!r}")
        self.subject = _validate_no_wildcard("SupportContactSpec.subject", self.subject)
        self.target = _validate_no_wildcard("SupportContactSpec.target", self.target)
        if self.part is not None:
            self.part = _validate_no_wildcard("SupportContactSpec.part", self.part)
        if self.target_part is not None:
            self.target_part = _validate_no_wildcard("SupportContactSpec.target_part", self.target_part)
        if self.max_gap_m is None:
            self.max_gap_m = DEFAULT_SUPPORT_GAPS_M[self.kind]
        if not math.isfinite(self.max_gap_m) or self.max_gap_m < 0.0:
            raise ValueError("SupportContactSpec.max_gap_m must be finite and >= 0")
        if self.max_slip_m is not None and (not math.isfinite(self.max_slip_m) or self.max_slip_m < 0.0):
            raise ValueError("SupportContactSpec.max_slip_m must be finite and >= 0")
        if self.max_penetration_m is not None and (not math.isfinite(self.max_penetration_m) or self.max_penetration_m<0):
            raise ValueError('SupportContactSpec.max_penetration_m must be finite and nonnegative')
        if self.start_frame is not None and self.end_frame is not None and self.start_frame > self.end_frame:
            raise ValueError(f"SupportContactSpec window start ({self.start_frame}) > end ({self.end_frame})")

    @classmethod
    def coerce(cls, raw: "SupportContactSpec | dict[str, Any]") -> "SupportContactSpec":
        if isinstance(raw, cls):
            return raw
        if isinstance(raw, dict):
            return cls(**raw)
        raise TypeError(f"Expected SupportContactSpec or dict, got {type(raw).__name__}")

    def active_at(self, frame: float) -> bool:
        if self.start_frame is not None and frame < self.start_frame - 1e-6:
            return False
        if self.end_frame is not None and frame > self.end_frame + 1e-6:
            return False
        return True


@dataclass
class FootConfig:
    """Foot-support and gait ground settings."""
    ground: str | bpy.types.Object | Sequence[str | bpy.types.Object] | Callable | None = None
    slip_limit_mm: float = 2.0
    sole_depth_limit_mm: float = 2.0
    riser_pen_limit_mm: float = 2.0
    stair_hover_limit_mm: float = 8.0
    touch_m: float = 0.003
    allow_in_place: bool = False
    require_strides: bool | None = None
    stand_knee_limit_deg: float | None = None
    airborne_windows: dict[str, Sequence[tuple[float,float]]] = field(default_factory=dict)

    def __post_init__(self):
        for name, windows in self.airborne_windows.items():
            _validate_no_wildcard('Airborne subject',name)
            for first,last in windows:
                if not (math.isfinite(first) and math.isfinite(last) and first<=last):
                    raise ValueError('An airborne window needs two ordered, finite frame numbers')

    @classmethod
    def coerce(cls, raw: "FootConfig | dict[str, Any] | None") -> "FootConfig":
        if raw is None:
            return cls()
        if isinstance(raw, cls):
            return raw
        if isinstance(raw, dict):
            return cls(**raw)
        raise TypeError(f"Expected FootConfig or dict, got {type(raw).__name__}")


@dataclass
class ContinuityConfig:
    """Thresholds and seam settings for jump, flip, spin, and acceleration checks."""
    jump_min_m: float = 0.002
    jump_ratio: float = 1.5
    jump_window: int = 8
    limb_spin_limit_deg: float = 18.0
    joint_accel_60: float = 160.0
    joint_accel_120: float = 230.0
    flip_limit_deg: float = 20.0
    flip_ratio: float = 2.5
    cuts: tuple[float, ...] = ()
    loop: bool = False
    loop_mode: str = "wrap"  # 'wrap' (last -> first is 1 step) | 'closed_endpoints' (end == start)

    @classmethod
    def coerce(cls, raw: "ContinuityConfig | dict[str, Any] | None") -> "ContinuityConfig":
        if raw is None:
            return cls()
        if isinstance(raw, cls):
            return raw
        if isinstance(raw, dict):
            d = dict(raw)
            if "cuts" in d and d["cuts"] is not None:
                d["cuts"] = tuple(float(c) for c in d["cuts"])
            return cls(**d)
        raise TypeError(f"Expected ContinuityConfig or dict, got {type(raw).__name__}")


# ── Output Report Dataclasses ────────────────────────────────────────────────

@dataclass
class Finding:
    """One range-merged motion finding with worst frame and responsible parts."""
    category: str
    code: str
    severity: str  # 'error' | 'incomplete' | 'warning'
    subject: str
    parts: list[str]
    start_frame: float | None
    end_frame: float | None
    worst_frame: float | None
    sample_count: int
    measured: float
    limit: float
    unit: str
    message: str
    details: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "category": self.category,
            "code": self.code,
            "severity": self.severity,
            "subject": self.subject,
            "parts": list(self.parts),
            "start_frame": None if self.start_frame is None else round(float(self.start_frame), 3),
            "end_frame": None if self.end_frame is None else round(float(self.end_frame), 3),
            "worst_frame": None if self.worst_frame is None else round(float(self.worst_frame), 3),
            "sample_count": int(self.sample_count),
            "measured": round(float(self.measured), 6) if math.isfinite(self.measured) else None,
            "limit": round(float(self.limit), 6) if math.isfinite(self.limit) else None,
            "unit": self.unit,
            "message": self.message,
            "details": self.details,
        }


@dataclass
class CategoryDecision:
    label: str
    decision: str  # 'pass' | 'fail' | 'incomplete'
    complete: bool
    blocks_completion: bool
    findings: list[Finding]
    incomplete_reasons: list[dict[str, Any]]
    summary: str
    metrics: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "decision": self.decision,
            "complete": self.complete,
            "blocks_completion": self.blocks_completion,
            "findings": [f.to_dict() for f in self.findings],
            "incomplete_reasons": list(self.incomplete_reasons),
            "summary": self.summary,
            "metrics": self.metrics,
        }


@dataclass
class MotionCheckReport:
    schema_version: int
    scene: str
    status: str  # 'pass' | 'fail' | 'incomplete'
    passed: bool
    complete: bool
    blocks_completion: bool
    frame_start: float
    frame_end: float
    step: float
    fps: float
    loop: bool
    categories: dict[str, CategoryDecision]
    coverage: dict[str, Any]
    diagnostics: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "scene": self.scene,
            "status": self.status,
            "passed": self.passed,
            "complete": self.complete,
            "blocks_completion": self.blocks_completion,
            "frame_start": round(float(self.frame_start), 3),
            "frame_end": round(float(self.frame_end), 3),
            "step": round(float(self.step), 4),
            "fps": round(float(self.fps), 3),
            "loop": self.loop,
            "categories": {k: v.to_dict() for k, v in self.categories.items()},
            "coverage": self.coverage,
            "diagnostics": self.diagnostics,
        }

    def format_text(self) -> str:
        lines = [
            f"{REPORT_TEXT_NAME}: {self.scene} (frames {self.frame_start:g}..{self.frame_end:g}, step {self.step:g}, {self.fps:g} fps)",
            f"Overall: {self.status.upper()} (complete={self.complete}, blocks_completion={self.blocks_completion})",
            "",
        ]
        for key in ("no_unintended_overlap", "contact_and_support", "continuity"):
            cat = self.categories[key]
            lines.append(f"[{cat.decision.upper()}] {cat.label}: {cat.summary}")
            for f in cat.findings:
                lines.append(f"  - [{f.code}] {f.message}")
            for r in cat.incomplete_reasons:
                lines.append(f"  - [INCOMPLETE/{r.get('code', 'INCOMPLETE')}] {r.get('message', '')}")
        st = self.diagnostics.get("stats", {})
        cov = self.coverage
        if not cov.get('full_timeline', False):
            intervals = ', '.join(f'{a:g}–{b:g}' for a,b in cov.get('evaluated_spans', ()))
            lines.append(f'Partial coverage covers frames {intervals}. A full check is still required.')
        lines.extend([
            "",
            f"Coverage: mode={cov.get('mode')}, samples={cov.get('sample_count')}/{cov.get('full_sample_count')}, "
            f"subdiv_evals={st.get('subdivision_evaluations', 0)}, loop_seam={cov.get('loop_seam_checked')}",
            f"Work: scene_evals={st.get('scene_evaluations', 0)}, static_bvhs={st.get('static_bvh_builds', 0)}, "
            f"dynamic_bvhs={st.get('dynamic_bvh_builds', 0)}, narrow_pairs={st.get('narrow_phase_pair_tests', 0)}, "
            f"broad_culled={st.get('broad_phase_culled', 0)}, slack_culled={st.get('slack_culled', 0)}, "
            f"time={st.get('wall_seconds', 0.0):.3f}s",
        ])
        return "\n".join(lines)


# ── Range Merging Accumulator ────────────────────────────────────────────────

def _fmt_span(a: float | None, b: float | None, worst: float | None) -> str:
    if a is None:
        return "scene"
    if b is None or abs(b - a) < 1e-4:
        return f"frame {a:g}"
    if worst is not None:
        return f"frames {a:g}-{b:g} (worst {worst:g})"
    return f"frames {a:g}-{b:g}"


class _RangeAccumulator:
    """Combines repeated per-sample findings for the same `(category, code, subject, parts)` into ranges."""

    def __init__(self, step: float) -> None:
        self.step = float(step)
        self._active: dict[tuple[str, str, str, tuple[str, ...]], dict[str, Any]] = {}
        self._closed: list[dict[str, Any]] = []

    def add(
        self,
        *,
        category: str,
        code: str,
        subject: str,
        parts: Sequence[str],
        frame: float | None,
        measured: float,
        limit: float,
        unit: str,
        message_fn: Callable[[float, float, float | None, float | None, float | None], str],
        severity: str = "error",
        lower_is_worse: bool = False,
        details: dict[str, Any] | None = None,
    ) -> None:
        key = (category, code, subject, tuple(parts))
        old = self._active.get(key)
        max_gap = self.step + 1e-3
        if (
            old is not None
            and frame is not None
            and old["end_frame"] is not None
            and frame >= old["start_frame"] - 1e-4
            and frame <= old["end_frame"] + max_gap
        ):
            old["end_frame"] = max(old["end_frame"], frame)
            old["sample_count"] += 1
            is_worse = (measured < old["measured"]) if lower_is_worse else (measured > old["measured"])
            if is_worse:
                old["measured"] = measured
                old["limit"] = limit
                old["worst_frame"] = frame
                old["details"] = dict(details or {})
                old["message_fn"] = message_fn
            return
        if old is not None:
            self._closed.append(old)
        self._active[key] = {
            "category": category,
            "code": code,
            "severity": severity,
            "subject": subject,
            "parts": list(parts),
            "start_frame": frame,
            "end_frame": frame,
            "worst_frame": frame,
            "sample_count": 1,
            "measured": measured,
            "limit": limit,
            "unit": unit,
            "message_fn": message_fn,
            "details": dict(details or {}),
        }

    def break_all(self) -> None:
        """Close all open ranges (at timeline gaps or deliberate shot cuts)."""
        if self._active:
            self._closed.extend(self._active.values())
            self._active.clear()

    def findings_for(self, category: str) -> list[Finding]:
        all_rows = [r for r in (*self._closed, *self._active.values()) if r["category"] == category]
        all_rows.sort(key=lambda r: (
            r["start_frame"] if r["start_frame"] is not None else -1e9,
            r["code"],
            r["subject"],
            tuple(r["parts"]),
        ))
        out: list[Finding] = []
        for r in all_rows:
            msg = r["message_fn"](r["measured"], r["limit"], r["start_frame"], r["end_frame"], r["worst_frame"])
            out.append(Finding(
                category=r["category"],
                code=r["code"],
                severity=r["severity"],
                subject=r["subject"],
                parts=r["parts"],
                start_frame=r["start_frame"],
                end_frame=r["end_frame"],
                worst_frame=r["worst_frame"],
                sample_count=r["sample_count"],
                measured=r["measured"],
                limit=r["limit"],
                unit=r["unit"],
                message=msg,
                details=r["details"],
            ))
        return out
