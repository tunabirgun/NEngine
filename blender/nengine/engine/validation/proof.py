# SPDX-License-Identifier: MIT
# Translated from src/validation/proof.js. Do not edit.
"""NEngine Audit Proof: Counts of What Was Checked, and Planted Faults

An audit can pass because everything is right, or because it looked at nothing: a wrong frame
range, a name that matches no mesh, a list that is empty. Both print `ok: true`. Two habits tell
them apart:

  withChecked   states what a report looked at and fails it when a count is zero
  proveAudit      runs an audit, then runs it again on planted faults that it has to find

Reports keep their own fields; these functions add `checked`, `planted`, and violations. Some audits
of the engine count for themselves and call their violations `faults` or their counts `checks`;
`proveAudit` reads those too.
"""
from ..js import (JsTypeError, Obj, RangeError, Set, call, concat, default, entries as js_entries, filter_with,
    freeze_data, from_entries, get, includes, is_number, is_object, merge, nil, take, text, truthy, undefined, values)
PROOF_VIOLATION_CODES = freeze_data(["NOTHING_CHECKED", "PLANTED_FAULT_MISSED"])

def violationsOf(report):
    return default(report.faults if nil(report.violations) else report.violations, [])

def countsOf(report):
    """The counts of a report in any of the forms the engine uses, or null."""
    checked, checks, tested = report.checked, report.checks, report.tested
    if is_number(checked) or checked and is_object(checked):
        return asCounts(checked)
    if checks and is_object(checks):
        def fn(item):
            name, c = take(item, 2)
            return [name, default(get(c, "tested"), 0)]
        return from_entries([fn(v) for v in js_entries(checks)])
    return Obj(items=tested) if is_number(tested) else None

def asCounts(checked):
    return Obj(items=checked) if is_number(checked) else checked

def emptyCounts(checked):
    if checked is None or not is_object(checked):
        return None
    entries = js_entries(checked)
    def fn(item):
        _, n = take(item, 2)
        return not n > 0
    return [name for name, *_ in filter_with(entries, fn)] if len(entries) else ["items"]

def joined(violations, extra):
    return Obj(ok=len(violations) + len(extra) == 0, violations=[*violations, *extra])

def withChecked(report, checked, opts=undefined):
    """Adds `checked` to a report. `checked` is a number or named counts such as
    `{ hands: 4, steps: 480 }`; every one of them must be above zero, or the report fails.
    """
    opts = default(opts, Obj())
    name = opts.name
    if name is undefined:
        name = "audit"
    counts = asCounts(checked)
    empty = emptyCounts(counts)
    if not truthy(empty):
        raise JsTypeError(f"withChecked: expected a number or named counts for {name}")
    extra = [Obj(code="NOTHING_CHECKED", id=name, what=what,
        message=f"{name} looked at no {text(what)}, so it proves nothing", suggestedFix=Obj(action="checkInput",
        id=name, what=what)) for what in empty]
    passed = report.ok is not False
    out = merge(report, joined(default(report.violations, []), extra), checked=freeze_data(merge(counts)))
    if out.ok:
        out.ok = passed
    return out

def countOf(report, codes):
    return len([v for v in violationsOf(report) if not truthy(codes) or includes(codes, v.code)])

def runFault(fault, audit):
    if callable(get(fault, "run")):
        return fault.run()
    undo = fault.plant()
    try:
        return audit()
    finally:
        call(undo)

def proveAudit(audit=undefined, faults=undefined, opts=undefined):
    """Runs `audit()` and then every planted fault, and returns the first report with the outcome of the
    faults. It fails when the audit fails, when its counts are missing or all zero, or when a fault goes
    unnoticed; which single counts must not be zero is for the audit to say (`withChecked`). With `audit` returning a promise, use `await` on the parts yourself.

      audit    `() => report`, a report of `{ ok, violations, checked }`
      faults   at least one of `{ name, code, plant }` or `{ name, code, run }`
                 plant   breaks the scene and returns the function that repairs it
                 run     returns the report of the same audit on a faulty copy
                 code    violation code, or a list, that has to appear more often than without the fault
    """
    opts = default(opts, Obj())
    name = opts.name
    if name is undefined:
        name = "audit"
    if not callable(audit):
        raise JsTypeError("proveAudit: expected a function that returns a report")
    if not isinstance(faults, list) or not len(faults):
        raise RangeError("proveAudit: an audit proves itself on at least one planted fault")
    for f in faults:
        if not get(f, "name") or not callable(get(f, "plant")) and not callable(get(f, "run")):
            raise JsTypeError("proveAudit: a fault needs a name and either plant or run")
    report = audit()
    if callable(get(report, "then")):
        raise JsTypeError("proveAudit: expected a report, got a promise")
    extra = []
    counts = countsOf(report)
    if not counts or not any(n > 0 for n in values(counts)):
        extra.append(Obj(code="NOTHING_CHECKED", id=name, what="items",
            message=f"{name} does not say what it looked at, or looked at nothing",
            suggestedFix=Obj(action="checkInput", id=name, what="items")))
    def fn(f):
        codes = None if nil(f.code) else concat([], f.code)
        faulty = runFault(f, audit)
        found = faulty.ok is False and countOf(faulty, codes) > countOf(report, codes)
        if not found:
            extra.append(Obj(code="PLANTED_FAULT_MISSED", id=name, what=f.name,
                message=f"{name} does not notice the planted fault \"{text(f.name)}\"",
                suggestedFix=Obj(action="repairAudit", id=name, what=f.name)))
        return freeze_data(Obj(name=f.name, found=found, codes=[*Set([v.code for v in violationsOf(faulty)])]))
    outcome = [fn(v) for v in faults]
    passed = report.ok is not False
    out = merge(report, joined(violationsOf(report), extra), planted=outcome)
    if out.ok:
        out.ok = passed
    return out

