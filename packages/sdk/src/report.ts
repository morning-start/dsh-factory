/**
 * `@morning-start/dsh-factory-sdk/report`
 *
 * The shared, dependency-free shape for check reports and workflow steps.
 * Tools, CLIs and agents can speak the same vocabulary without importing the
 * host runtime or any workflow implementation:
 *
 *   const report = createReport(findings)
 *   report.ok            // fail === 0
 *   report.summary       // { pass, warn, fail }
 *   report.findings      // [{ id, status, message, file?, line? }]
 *
 * Pure data + pure functions. Rendering to text (or a tool result) is the
 * caller's job.
 */

/** One finding's severity. */
export type ReportStatus = 'pass' | 'warn' | 'fail'

/** One check result. `file` / `line` let a caller jump to the spot. */
export interface Finding {
  readonly id: string
  readonly status: ReportStatus
  readonly message: string
  readonly file?: string
  readonly line?: number
}

/** Counts by status. */
export interface ReportSummary {
  readonly pass: number
  readonly warn: number
  readonly fail: number
}

/** A check report: summary + every finding, in the order they were produced. */
export interface Report {
  readonly ok: boolean
  readonly summary: ReportSummary
  readonly findings: readonly Finding[]
}

/** One step of a multi-step workflow. */
export interface StepResult {
  readonly step: string
  readonly ok: boolean
  readonly detail?: string
}

/** Count findings by status. */
export function summarizeFindings(findings: readonly Finding[]): ReportSummary {
  let pass = 0
  let warn = 0
  let fail = 0
  for (const finding of findings) {
    if (finding.status === 'pass') pass += 1
    else if (finding.status === 'warn') warn += 1
    else fail += 1
  }
  return { pass, warn, fail }
}

/** Build an aggregate report from findings. `ok` is true only with zero failures. */
export function createReport(findings: readonly Finding[]): Report {
  const summary = summarizeFindings(findings)
  return { ok: summary.fail === 0, summary, findings }
}

/** Just the failures of a report, in order. */
export function failuresOf(report: Pick<Report, 'findings'>): readonly Finding[] {
  return report.findings.filter(finding => finding.status === 'fail')
}

/** Render one finding as a single line; UI/CLI decide whether to print it. */
export function formatFinding(finding: Finding): string {
  const location =
    finding.file === undefined
      ? ''
      : ` (${finding.file}${finding.line === undefined ? '' : `:${finding.line}`})`
  return `${finding.status.toUpperCase()} ${finding.id}: ${finding.message}${location}`
}

/** Render the non-pass findings of a report as lines. */
export function formatFindings(findings: readonly Finding[]): string[] {
  return findings.filter(finding => finding.status !== 'pass').map(formatFinding)
}
