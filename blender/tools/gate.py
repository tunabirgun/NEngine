# SPDX-License-Identifier: GPL-3.0-or-later
"""General capability and quality gate for animated Blender films.

Run via: ./gate.sh MASTER.blend VARIANT [--capabilities FILE] [--allowed FILE]
Paths, ignored engine plumbing, part globs, checks and allowed faults live in
capabilities.json and allowed.json so this script works unchanged on any film.
"""
import argparse
import json
import os
import re
import sys
import warnings
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from popping_check import _hide_fcurves

def _rendered_sometime(obj):
    return not obj.hide_render or any(key.co.y < .5 for curve in _hide_fcurves(obj) for key in curve.keyframe_points)

warnings.filterwarnings("ignore", category=DeprecationWarning)

SKIP_DIRS = {".git", ".venv", "venv", "__pycache__", "node_modules", "outdated"}
VALID_STATES = {"USED", "BETTER", "MISSING", "NOT HERE"}


def glob_to_re(pattern):
    """Compile a POSIX path glob supporting **, *, ? to an anchored regex."""
    i, n, out = 0, len(pattern), ["^"]
    while i < n:
        c = pattern[i]
        if c == "*":
            if i + 1 < n and pattern[i + 1] == "*":
                if i + 2 < n and pattern[i + 2] == "/":
                    out.append("(?:.*/)?")
                    i += 3
                else:
                    out.append(".*")
                    i += 2
            else:
                out.append("[^/]*")
                i += 1
        elif c == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(c))
            i += 1
    out.append("$")
    return re.compile("".join(out))


def resolve_path(raw, base):
    p = Path(raw)
    return p if p.is_absolute() else (base / p).resolve()


def iter_files(root, suffix=None):
    if not root.exists():
        return
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            if suffix is None or fn.endswith(suffix):
                yield Path(dirpath) / fn


def match_any(text, regexes):
    return any(rx.match(text) for rx in regexes)


def other_hour_tagged(stem, hour, all_hours):
    for h in all_hours:
        if h == hour:
            continue
        if stem.endswith(f"-{h}") or f"-{h}-" in stem:
            return True
    return False


def matching_parts(parts_dir, globs, ignore_globs, hour, all_hours):
    if not parts_dir.exists():
        return []
    inc = [glob_to_re(g.replace("{hour}", hour)) for g in globs]
    exc = [glob_to_re(g.replace("{hour}", hour)) for g in ignore_globs]
    found = []
    for p in sorted(parts_dir.iterdir()):
        if not p.is_file():
            continue
        name = p.name
        if not match_any(name, inc) or match_any(name, exc):
            continue
        if other_hour_tagged(p.stem, hour, all_hours):
            continue
        found.append(p)
    return found


def check_source_evidence(spec, source_roots, base_dir):
    if not spec or "::" not in spec:
        return False
    glob_part, pat = [s.strip() for s in spec.split("::", 1)]
    rx = re.compile(pat)
    for raw_glob in [g.strip() for g in glob_part.split(",") if g.strip()]:
        parts = raw_glob.split("/", 1)
        if len(parts) == 2 and parts[0] in source_roots:
            root, sub = source_roots[parts[0]], parts[1]
        else:
            root, sub = base_dir, raw_glob
        glob_rx = glob_to_re(sub)
        for f in iter_files(root):
            rel = f.relative_to(root).as_posix()
            if glob_rx.match(rel):
                try:
                    if rx.search(f.read_text(errors="ignore")):
                        return True
                except OSError:
                    continue
    return False


class SceneIndex:
    """Single-pass snapshot of visible objects, materials, node groups and props."""

    def __init__(self, scene):
        self.scene = scene
        self.visible_objects = []
        self.visible_instanced = []
        self.used_materials = {}
        self.active_node_groups = {}
        self.active_props = set()
        self._build()

    def _collect_node_tree(self, tree, seen):
        if tree is None or id(tree) in seen:
            return
        seen.add(id(tree))
        self.active_node_groups[tree.name] = tree
        for node in getattr(tree, "nodes", ()):
            sub = getattr(node, "node_tree", None)
            if sub is not None:
                self._collect_node_tree(sub, seen)
            if node.type == "SET_MATERIAL":
                mat_in = node.inputs.get("Material") if hasattr(node, "inputs") else None
                mat = getattr(mat_in, "default_value", None)
                if mat is not None and isinstance(mat, bpy.types.Material):
                    self.used_materials[mat.name] = mat
                    if mat.node_tree:
                        self._collect_node_tree(mat.node_tree, seen)

    def _render_visible_in_collections(self, obj, col, active=True):
        if not active or col.hide_render:
            return False
        if obj.name in col.objects:
            return True
        return any(self._render_visible_in_collections(obj, c, True) for c in col.children)

    def _walk_instance_collection(self, col, out):
        if col.hide_render:
            return
        for o in col.objects:
            if _rendered_sometime(o):
                out.append(o)
                if o.instance_type == "COLLECTION" and o.instance_collection:
                    self._walk_instance_collection(o.instance_collection, out)
        for c in col.children:
            self._walk_instance_collection(c, out)

    def _build(self):
        bpy.context.view_layer.update()
        s = self.scene
        seen_trees = set()
        self.active_props.update(k for k in s.keys() if not k.startswith("_"))
        if s.world:
            self.active_props.update(k for k in s.world.keys() if not k.startswith("_"))
            if s.world.node_tree:
                self._collect_node_tree(s.world.node_tree, seen_trees)
        comp = getattr(s, "compositing_node_group", None)
        if s.render.use_compositing and comp is not None:
            self._collect_node_tree(comp, seen_trees)

        for o in s.objects:
            if not _rendered_sometime(o) or o.name not in bpy.context.view_layer.objects:
                continue
            if not self._render_visible_in_collections(o, s.collection):
                continue
            self.visible_objects.append(o)
            if o.instance_type == "COLLECTION" and o.instance_collection:
                self._walk_instance_collection(o.instance_collection, self.visible_instanced)

        all_vis = self.visible_objects + self.visible_instanced
        for o in all_vis:
            self.active_props.update(k for k in o.keys() if not k.startswith("_"))
            if o.data is not None:
                self.active_props.update(k for k in o.data.keys() if not k.startswith("_"))
                for m in getattr(o.data, "materials", ()):
                    if m is not None:
                        self.used_materials[m.name] = m
            for mod in o.modifiers:
                if mod.type == "NODES" and mod.show_render and mod.node_group:
                    self._collect_node_tree(mod.node_group, seen_trees)

        for m in list(self.used_materials.values()):
            self.active_props.update(k for k in m.keys() if not k.startswith("_"))
            if m.node_tree:
                self._collect_node_tree(m.node_tree, seen_trees)

    def match_clause(self, clause):
        kind, _, arg = clause.partition(":")
        kind, arg = kind.strip(), arg.strip()
        if not arg:
            return False
        if kind == "object":
            rx = re.compile(arg)
            return any(rx.search(o.name) for o in self.visible_objects)
        if kind == "object_mod":
            obj_pat, _, mod_pat = arg.partition("|")
            orx, mrx = re.compile(obj_pat), re.compile(mod_pat)
            return any(
                orx.search(o.name)
                and any(m.show_render and m.show_viewport and mrx.search(m.name) for m in o.modifiers)
                for o in self.visible_objects
            )
        if kind == "modifier":
            rx = re.compile(arg)
            return any(
                m.show_render and m.show_viewport and rx.search(m.name)
                for o in self.visible_objects
                for m in o.modifiers
            )
        if kind == "material":
            rx = re.compile(arg)
            return any(rx.search(name) for name in self.used_materials)
        if kind == "node_group":
            rx = re.compile(arg)
            return any(rx.search(name) for name in self.active_node_groups)
        if kind == "prop":
            rx = re.compile(arg)
            return any(rx.search(k) for k in self.active_props)
        if kind == "light":
            parts = arg.split(":", 1)
            ltype = parts[0].upper()
            nrx = re.compile(parts[1]) if len(parts) == 2 else None
            return any(
                o.type == "LIGHT"
                and o.data
                and o.data.type == ltype
                and (nrx is None or nrx.search(o.name))
                for o in self.visible_objects + self.visible_instanced
            )
        if kind == "world":
            rx = re.compile(arg)
            w = self.scene.world
            if not w:
                return False
            if rx.search(w.name):
                return True
            if w.node_tree:
                return any(
                    rx.search(n.name) or (n.type == "GROUP" and n.node_tree and rx.search(n.node_tree.name))
                    for n in w.node_tree.nodes
                )
            return False
        if kind == "compositor":
            rx = re.compile(arg)
            comp = getattr(self.scene, "compositing_node_group", None)
            if not self.scene.render.use_compositing or comp is None:
                return False
            return rx.search(comp.name) is not None or any(
                rx.search(n.name) or (n.type == "GROUP" and n.node_tree and rx.search(n.node_tree.name))
                for n in comp.nodes
            )
        if kind == "view":
            rx = re.compile(arg)
            vs = self.scene.view_settings
            return rx.search(f"{vs.view_transform} | {vs.look}") is not None
        if kind == "volume":
            rx = re.compile(arg)
            for o in self.visible_objects + self.visible_instanced:
                if o.type == "VOLUME" and rx.search(o.name):
                    return True
            for m in self.used_materials.values():
                if m.node_tree and any(
                    n.type in ("VOLUME_SCATTER", "VOLUME_ABSORPTION", "VOLUME_PRINCIPLED")
                    and (rx.search(m.name) or rx.search(n.name))
                    for n in m.node_tree.nodes
                ):
                    return True
            w = self.scene.world
            if w and w.node_tree and any(
                n.type in ("VOLUME_SCATTER", "VOLUME_ABSORPTION", "VOLUME_PRINCIPLED")
                and (rx.search(w.name) or rx.search(n.name))
                for n in w.node_tree.nodes
            ):
                return True
            return False
        if kind == "shape_key":
            rx = re.compile(arg)
            return any(
                o.type == "MESH"
                and o.data
                and o.data.shape_keys
                and any(kb.name != "Basis" and rx.search(kb.name) for kb in o.data.shape_keys.key_blocks)
                for o in self.visible_objects + self.visible_instanced
            )
        return False

    def match(self, spec):
        clauses = [c.strip() for c in spec.split("&&") if c.strip()]
        return [c for c in clauses if not self.match_clause(c)]


def match_allowed_fault(fault_key, rules):
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        reason = str(rule.get("reason", "")).strip()
        if not reason:
            continue
        if "key" in rule and rule["key"] == fault_key:
            return True
        if "pattern" in rule and re.search(rule["pattern"], fault_key):
            return True
    return False


def run_gate(hour, cap_path, allowed_path):
    base = allowed_path.parent
    caps = json.loads(cap_path.read_text())
    cfg = json.loads(allowed_path.read_text())
    paths = cfg.get("paths", {})
    reasons = []

    engine_repo = resolve_path(paths["engine_repo"], base) if paths.get("engine_repo") else None
    engine_copy = resolve_path(paths["engine_copy"], base) if paths.get("engine_copy") else None
    parts_dir = resolve_path(paths["parts_dir"], base) if paths.get("parts_dir") else None
    checks_dir = resolve_path(paths["checks_dir"], base) if paths.get("checks_dir") else None
    source_roots = {k: resolve_path(v, base) for k, v in paths.get("source_roots", {}).items()}
    all_hours = cfg.get("hours", [])

    # (a) Engine module coverage
    ignore_rx = [glob_to_re(p) for p in cfg.get("ignore_modules", [])]
    cap_mod_rx = [glob_to_re(m) for e in caps for m in e.get("modules", [])]
    if engine_repo is None or not engine_repo.exists():
        reasons.append(f"(a) engine_repo not found: {engine_repo}")
    else:
        for f in sorted(iter_files(engine_repo, ".py")):
            rel = f.relative_to(engine_repo).as_posix()
            if match_any(rel, ignore_rx):
                continue
            if not match_any(rel, cap_mod_rx):
                reasons.append(f"(a) unmapped engine module: {rel}")

    sidx = SceneIndex(bpy.context.scene)

    # (b) & (c) Ability state and evidence
    summary_lines = []
    for e in caps:
        ability = e.get("ability", "<unnamed>")
        state = e.get("state", "")
        hours = e.get("hours", [])
        in_hour = hour in hours
        if state not in VALID_STATES:
            reasons.append(f"(b) invalid state '{state}' on '{ability}'")
            continue
        if state == "NOT HERE" and in_hour:
            reasons.append(f"(b) contradictory NOT HERE with variant '{hour}' on '{ability}'")
            continue
        if in_hour and state == "MISSING":
            detail = e.get("where") or e.get("reason") or "missing"
            reasons.append(f"(b) missing ability for {hour}: {ability} ({detail})")
        elif in_hour and state in ("USED", "BETTER"):
            ev = e.get("evidence") or {}
            src = ev.get("source")
            scn = ev.get("scene")
            if not src or not check_source_evidence(src, source_roots, base):
                reasons.append(f"(c) source evidence missing for '{ability}': {src}")
            if scn:
                for m in sidx.match(scn):
                    reasons.append(f"(c) scene evidence missing for '{ability}': {m}")
        tag = f"{state:<8}" if in_hour or state == "NOT HERE" else f"{state:<8}(other)"
        summary_lines.append(f"{tag} | {ability}")

    # (d) Project engine copy freshness
    if engine_repo and engine_repo.exists() and engine_copy and engine_copy.resolve() != engine_repo.resolve():
        if not engine_copy.exists():
            reasons.append(f"(d) engine_copy not found: {engine_copy}")
        else:
            for rf in sorted(iter_files(engine_repo, ".py")):
                rel = rf.relative_to(engine_repo).as_posix()
                cf = engine_copy / rel
                if not cf.exists():
                    reasons.append(f"(d) engine copy missing file: {rel}")
                elif match_allowed_fault(rel, cfg.get("own_files", [])):
                    continue
                elif rf.read_bytes() != cf.read_bytes() and rf.stat().st_mtime > cf.stat().st_mtime:
                    reasons.append(f"(d) engine copy older than repo and different: {rel}")

    # (e) Parts newer than master
    master_file = Path(bpy.data.filepath) if bpy.data.filepath else None
    parts_cfg = cfg.get("parts", {})
    if parts_dir and master_file and master_file.exists():
        master_mtime = master_file.stat().st_mtime
        rel_parts = matching_parts(
            parts_dir,
            parts_cfg.get("include", ["*.blend"]),
            parts_cfg.get("ignore", []),
            hour,
            all_hours,
        )
        for p in rel_parts:
            dt = p.stat().st_mtime - master_mtime
            if dt > 1e-3:
                reasons.append(f"(e) part newer than master: {p.name} (+{int(round(dt))}s)")

    # (f) Overlap & movement check results freshness and unallowed faults
    allowed_faults = cfg.get("allowed_faults", {})
    for name, rules in allowed_faults.items():
        for idx, rule in enumerate(rules):
            if not isinstance(rule, dict) or not isinstance(rule.get("reason"), str) or not rule["reason"].strip():
                reasons.append(f"(f) allowed_faults[{name}][{idx}] missing reason")

    if checks_dir is not None:
        for spec in cfg.get("checks", []):
            cname = spec["name"]
            rpath = checks_dir / f"{cname}-{hour}.json"
            if not rpath.exists():
                reasons.append(f"(f) missing check result: {rpath.name}")
                continue
            try:
                res = json.loads(rpath.read_text())
            except Exception as exc:
                reasons.append(f"(f) unreadable check result {rpath.name}: {exc}")
                continue
            ctime = res.get("time")
            faults = res.get("faults")
            if res.get("quick") or res.get("partial"):
                reasons.append(f"(f) incomplete frame coverage in {rpath.name}")
            missing = res.get("unmeasured", None if cname == "preflight" else [])
            if (not isinstance(ctime, (int, float)) or not isinstance(faults, list) or not isinstance(missing, list)
                    or not all(isinstance(r, dict) and isinstance(r.get("key"), str) and r["key"] for r in missing)):
                reasons.append(f"(f) invalid schema in {rpath.name} (time, faults or unmeasured)")
                continue
            if parts_dir:
                checked = matching_parts(
                    parts_dir,
                    spec.get("parts", []),
                    parts_cfg.get("ignore", []),
                    hour,
                    all_hours,
                )
                for p in checked:
                    if p.stat().st_mtime > ctime + 1e-3:
                        reasons.append(f"(f) check {rpath.name} older than part {p.name}")
            rules = allowed_faults.get(cname, [])
            for fitem in [*faults, *("unmeasured | " + row["key"] for row in missing)]:
                fkey = fitem["key"] if isinstance(fitem, dict) and "key" in fitem else str(fitem)
                if not match_allowed_fault(fkey, rules):
                    reasons.append(f"(f) unallowed fault in {rpath.name}: {fkey}")
            for aitem in res.get("allowed", []):
                akey = aitem["key"] if isinstance(aitem, dict) and "key" in aitem else str(aitem)
                if not match_allowed_fault(akey, rules):
                    reasons.append(f"(f) unreasoned waiver in {rpath.name}: {akey}")

    # (g) Scene integrity: transparent shadows, missing textures, meshes without material
    ignore_ts = set(cfg.get("ignore_transparent_shadow_materials", []))
    for mname, mat in sorted(sidx.used_materials.items()):
        if mname not in ignore_ts and getattr(mat, "use_transparent_shadow", False):
            reasons.append(f"(g) material with see-through shadows: {mname}")

    for im in sorted(bpy.data.images, key=lambda x: x.name):
        if im.users <= 0 or im.source != "FILE" or im.packed_file is not None:
            continue
        raw = im.filepath
        resolved = bpy.path.abspath(raw, library=im.library) if raw else ""
        if not resolved or not Path(resolved).is_file():
            reasons.append(f"(g) missing texture: {im.name} ({raw})")

    seen_nomat = set()
    for o in sidx.visible_objects + sidx.visible_instanced:
        if o.type != "MESH" or o.data is None or len(o.data.polygons) == 0:
            continue
        if not any(m is not None for m in o.data.materials):
            if o.name not in seen_nomat:
                seen_nomat.add(o.name)
                reasons.append(f"(g) object without material: {o.name}")

    if reasons:
        print(f"GATE FAILED ({len(reasons)} reasons):")
        for r in reasons:
            print(r)
        return 1

    for line in summary_lines:
        print(line)
    print("GATE PASSED")
    return 0


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description="Film capability and quality gate")
    ap.add_argument("hour", help="Scene variant name (e.g. day, night)")
    ap.add_argument("--capabilities", help="Path to capabilities.json")
    ap.add_argument("--allowed", help="Path to allowed.json")
    args = ap.parse_args(argv)
    here = Path(__file__).resolve().parent
    cap_path = Path(args.capabilities).resolve() if args.capabilities else here / "capabilities.json"
    allowed_path = Path(args.allowed).resolve() if args.allowed else here / "allowed.json"
    sys.exit(run_gate(args.hour, cap_path, allowed_path))


if __name__ == "__main__":
    main()
