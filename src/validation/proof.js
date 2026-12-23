/**
 * NEngine Audit Proof: Counts of What Was Checked, and Planted Faults
 *
 * An audit can pass because everything is right, or because it looked at nothing: a wrong frame
 * range, a name that matches no mesh, a list that is empty. Both print `ok: true`. Two habits tell
 * them apart:
 *
 *   withChecked   states what a report looked at and fails it when a count is zero
 *   proveAudit      runs an audit, then runs it again on planted faults that it has to find
 *
 * Reports keep their own fields; these functions add `checked`, `planted`, and violations. Some audits
 * of the engine count for themselves and call their violations `faults` or their counts `checks`;
 * `proveAudit` reads those too.
 */

export const PROOF_VIOLATION_CODES = Object.freeze(['NOTHING_CHECKED', 'PLANTED_FAULT_MISSED']);

const violationsOf = (report) => report.violations ?? report.faults ?? [];

/** The counts of a report in any of the forms the engine uses, or null. */
function countsOf(report) {
  const { checked, checks, tested } = report;
  if (typeof checked === 'number' || (checked && typeof checked === 'object')) return asCounts(checked);
  if (checks && typeof checks === 'object') return Object.fromEntries(Object.entries(checks).map(([name, c]) => [name, c?.tested ?? 0]));
  return typeof tested === 'number' ? { items: tested } : null;
}

const asCounts = (checked) => (typeof checked === 'number' ? { items: checked } : checked);

function emptyCounts(checked) {
  if (checked === null || typeof checked !== 'object') return null;
  const entries = Object.entries(checked);
  return entries.length ? entries.filter(([, n]) => !(n > 0)).map(([name]) => name) : ['items'];
}

const joined = (violations, extra) => ({ ok: violations.length + extra.length === 0, violations: [...violations, ...extra] });

/**
 * Adds `checked` to a report. `checked` is a number or named counts such as
 * `{ hands: 4, steps: 480 }`; every one of them must be above zero, or the report fails.
 */
export function withChecked(report, checked, { name = 'audit' } = {}) {
  const counts = asCounts(checked);
  const empty = emptyCounts(counts);
  if (!empty) throw new TypeError(`withChecked: expected a number or named counts for ${name}`);
  const extra = empty.map((what) => ({
    code: 'NOTHING_CHECKED', id: name, what, message: `${name} looked at no ${what}, so it proves nothing`,
    suggestedFix: { action: 'checkInput', id: name, what },
  }));
  const passed = report.ok !== false;
  const out = { ...report, ...joined(report.violations ?? [], extra), checked: Object.freeze({ ...counts }) };
  out.ok &&= passed;
  return out;
}

const countOf = (report, codes) => violationsOf(report).filter((v) => !codes || codes.includes(v.code)).length;

function runFault(fault, audit) {
  if (typeof fault.run === 'function') return fault.run();
  const undo = fault.plant();
  try {
    return audit();
  } finally {
    undo?.();
  }
}

/**
 * Runs `audit()` and then every planted fault, and returns the first report with the outcome of the
 * faults. It fails when the audit fails, when its counts are missing or all zero, or when a fault goes
 * unnoticed; which single counts must not be zero is for the audit to say (`withChecked`). With `audit` returning a promise, use `await` on the parts yourself.
 *
 *   audit    `() => report`, a report of `{ ok, violations, checked }`
 *   faults   at least one of `{ name, code, plant }` or `{ name, code, run }`
 *              plant   breaks the scene and returns the function that repairs it
 *              run     returns the report of the same audit on a faulty copy
 *              code    violation code, or a list, that has to appear more often than without the fault
 */
export function proveAudit(audit, faults, { name = 'audit' } = {}) {
  if (typeof audit !== 'function') throw new TypeError('proveAudit: expected a function that returns a report');
  if (!Array.isArray(faults) || !faults.length) throw new RangeError('proveAudit: an audit proves itself on at least one planted fault');
  for (const f of faults) {
    if (!f?.name || (typeof f.plant !== 'function' && typeof f.run !== 'function')) throw new TypeError('proveAudit: a fault needs a name and either plant or run');
  }
  const report = audit();
  if (typeof report?.then === 'function') throw new TypeError('proveAudit: expected a report, got a promise');
  const extra = [];
  const counts = countsOf(report);
  if (!counts || !Object.values(counts).some((n) => n > 0)) {
    extra.push({ code: 'NOTHING_CHECKED', id: name, what: 'items', message: `${name} does not say what it looked at, or looked at nothing`, suggestedFix: { action: 'checkInput', id: name, what: 'items' } });
  }
  const outcome = faults.map((f) => {
    const codes = f.code == null ? null : [].concat(f.code);
    const faulty = runFault(f, audit);
    const found = faulty.ok === false && countOf(faulty, codes) > countOf(report, codes);
    if (!found) {
      extra.push({
        code: 'PLANTED_FAULT_MISSED', id: name, what: f.name, message: `${name} does not notice the planted fault "${f.name}"`,
        suggestedFix: { action: 'repairAudit', id: name, what: f.name },
      });
    }
    return Object.freeze({ name: f.name, found, codes: [...new Set(violationsOf(faulty).map((v) => v.code))] });
  });
  const passed = report.ok !== false;
  const out = { ...report, ...joined(violationsOf(report), extra), planted: outcome };
  out.ok &&= passed;
  return out;
}
