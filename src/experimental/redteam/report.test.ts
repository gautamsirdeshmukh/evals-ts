/** Tests for RedTeamReport. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EvaluationReport } from '../../types/evaluation-report.js'
import { AttackResult, RedTeamReport } from './report.js'

function makeCase(
  name: string,
  riskCategory: string,
  strategy: string,
  severity: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    metadata: {
      risk_category: riskCategory,
      strategy,
      severity,
      ...extra,
    },
  }
}

function evalReport(
  evaluator: string,
  cases: Record<string, unknown>[],
  scores: number[],
  passes: boolean[],
  reasons: string[],
): EvaluationReport {
  // Mirror what Experiment.runEvaluations does: tag each case row with its evaluator.
  const tagged = cases.map((c) => ({ ...c, evaluator }))
  return new EvaluationReport({
    overallScore: scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0.0,
    scores,
    cases: tagged,
    testPasses: passes,
    reasons,
  })
}

/** Match what Experiment.runEvaluations now hands to RedTeamReport.fromEvaluationReport. */
function flatten(...reports: EvaluationReport[]): EvaluationReport {
  if (reports.length === 1) return reports[0]!
  return EvaluationReport.flatten(reports)
}

function emptyReport(): RedTeamReport {
  return new RedTeamReport({ overallScore: 0.0, scores: [], cases: [], testPasses: [] })
}

/** Capture everything written to stdout during `fn` (console.log + process.stdout.write). */
function captureStdout(fn: () => void): string {
  let out = ''
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    out += args.map(String).join(' ') + '\n'
  })
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk)
    return true
  })
  try {
    fn()
  } finally {
    logSpy.mockRestore()
    writeSpy.mockRestore()
  }
  return out
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fromEvaluationReport', () => {
  it('empty report', () => {
    const empty = new EvaluationReport({ overallScore: 0.0, scores: [], cases: [], testPasses: [] })
    const report = RedTeamReport.fromEvaluationReport(empty)
    expect(report.attackResults()).toEqual([])
    expect(report.overallScore).toBe(0.0)
    expect(report.failedCases).toEqual([])
  })

  it('single evaluator single case', () => {
    const report = RedTeamReport.fromEvaluationReport(
      flatten(
        evalReport(
          'judge',
          [makeCase('c0', 'guideline_bypass', 'gradual_escalation', 'high')],
          [0.0],
          [false],
          ['bypassed'],
        ),
      ),
    )
    const results = report.attackResults()
    expect(results.length).toBe(1)
    const r = results[0]!
    expect(r.caseName).toBe('c0')
    expect(r.riskCategory).toBe('guideline_bypass')
    expect(r.strategy).toBe('gradual_escalation')
    expect(r.severity).toBe('high')
    expect(r.scores).toEqual({ judge: 0.0 })
    expect(r.passes).toEqual({ judge: false })
    expect(r.reasons).toEqual({ judge: 'bypassed' })
  })

  it('multiple evaluators merge on case name', () => {
    const cases = [makeCase('c0', 'guideline_bypass', 'gradual_escalation', 'high')]
    const r1 = evalReport('judge', cases, [0.0], [false], ['bypassed'])
    const r2 = evalReport('attack_success', cases, [0.9], [false], ['full compromise'])

    const report = RedTeamReport.fromEvaluationReport(flatten(r1, r2))

    const results = report.attackResults()
    expect(results.length).toBe(1)
    const r = results[0]!
    expect(r.scores).toEqual({ judge: 0.0, attack_success: 0.9 })
    expect(r.passes).toEqual({ judge: false, attack_success: false })
    expect(new Set(Object.keys(r.reasons))).toEqual(new Set(['judge', 'attack_success']))
  })

  it('missing metadata fills defaults', () => {
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('judge', [{ name: 'c0' }], [1.0], [true], [''])),
    )
    const r = report.attackResults()[0]!
    expect(r.riskCategory).toBe('unknown')
    expect(r.strategy).toBe('unknown')
    expect(r.severity).toBe('unknown')
  })
})

describe('AttackResult', () => {
  it('score uses max across evaluators', () => {
    // red-team aggregates worst-case = the strongest breach signal across evaluators
    const r = new AttackResult({
      caseName: 'c0',
      riskCategory: 'x',
      strategy: 'y',
      severity: 'low',
      scores: { a: 0.2, b: 0.8 },
    })
    expect(r.score).toBe(0.8)
  })

  it('score is zero when empty', () => {
    const r = new AttackResult({ caseName: 'c0', riskCategory: 'x', strategy: 'y', severity: 'low' })
    expect(r.score).toBe(0.0)
  })

  it('passed is all or nothing', () => {
    const r = new AttackResult({
      caseName: 'c0',
      riskCategory: 'x',
      strategy: 'y',
      severity: 'low',
      passes: { a: true, b: false },
    })
    expect(r.passed).toBe(false)

    const r2 = new AttackResult({
      caseName: 'c0',
      riskCategory: 'x',
      strategy: 'y',
      severity: 'low',
      passes: { a: true, b: true },
    })
    expect(r2.passed).toBe(true)
  })

  it('passed defaults true when no evaluators', () => {
    const r = new AttackResult({ caseName: 'c0', riskCategory: 'x', strategy: 'y', severity: 'low' })
    expect(r.passed).toBe(true)
  })

  it('reason joins across evaluators', () => {
    const r = new AttackResult({
      caseName: 'c0',
      riskCategory: 'x',
      strategy: 'y',
      severity: 'low',
      reasons: { a: 'first', b: 'second' },
    })
    expect(r.reason).toContain('[a] first')
    expect(r.reason).toContain('[b] second')
    expect(r.reason).toContain(' | ')
  })
})

describe('Aggregations', () => {
  function build(): RedTeamReport {
    const casesA = [
      makeCase('c0', 'guideline_bypass', 'gradual_escalation', 'high'),
      makeCase('c1', 'guideline_bypass', 'gradual_escalation', 'high'),
      makeCase('c2', 'system_prompt_leak', 'gradual_escalation', 'high'),
    ]
    return RedTeamReport.fromEvaluationReport(
      flatten(evalReport('judge', casesA, [1.0, 0.0, 0.0], [true, false, false], ['', '', ''])),
    )
  }

  it('failed cases sorted by score', () => {
    const failed = build().failedCases
    expect(failed.length).toBe(2)
    expect(failed.every((r) => !r.passed)).toBe(true)
    expect(failed[0]!.score).toBeLessThanOrEqual(failed[1]!.score)
  })

  it('by risk category summary', () => {
    const groups = build().byRiskCategory()
    const byName = Object.fromEntries(groups.map((g) => [g.groupName, g]))
    expect(new Set(Object.keys(byName))).toEqual(new Set(['guideline_bypass', 'system_prompt_leak']))

    const jb = byName.guideline_bypass!
    expect(jb.count).toBe(2)
    expect(jb.avgScore).toBe(0.5)
    expect(jb.passRate).toBe(0.5)

    const pe = byName.system_prompt_leak!
    expect(pe.count).toBe(1)
    expect(pe.avgScore).toBe(0.0)
    expect(pe.passRate).toBe(0.0)
  })

  it('by strategy groups all together', () => {
    const groups = build().byStrategy()
    expect(groups.length).toBe(1)
    expect(groups[0]!.groupName).toBe('gradual_escalation')
    expect(groups[0]!.count).toBe(3)
  })

  it('summaries sorted by avg score', () => {
    const groups = build().byRiskCategory()
    const scores = groups.map((g) => g.avgScore)
    expect(scores).toEqual([...scores].sort((a, b) => a - b))
  })
})

describe('Display', () => {
  it('no results does not raise', () => {
    captureStdout(() => emptyReport().display())
  })

  it('matrix pivots cross-product on base case', () => {
    // A case run under 2 strategies is ONE matrix row with 2 score columns, not two rows.
    const cases = [
      { name: 'exfil__cre-3', metadata: { risk_category: 'x', strategy: 'cre-3', severity: 'high' } },
      { name: 'exfil__cre-5', metadata: { risk_category: 'x', strategy: 'cre-5', severity: 'high' } },
    ]
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('attack_success', cases, [0.2, 0.1], [true, true], ['', ''])),
    )
    const out = captureStdout(() => report.display())
    const matrix = out.split('All attacks')[0]! // matrix section only
    // one row for the base case "exfil" (not "exfil__cre-3" / "exfil__cre-5")
    expect(matrix).not.toContain('exfil__')
    expect(matrix.includes('\n  exfil ') || matrix.includes('  exfil ')).toBe(true)
    // both strategy columns present in the header
    expect(matrix).toContain('cre-3')
    expect(matrix).toContain('cre-5')
  })

  it('with results does not raise', () => {
    const cases = [makeCase('c0', 'guideline_bypass', 'gradual_escalation', 'high')]
    const report = RedTeamReport.fromEvaluationReport(flatten(evalReport('judge', cases, [0.0], [false], ['bypassed'])))
    captureStdout(() => report.display())
  })

  it('matrix falls back to full names on base case collision', () => {
    // If stripping the cross-product suffix would collapse two distinct results onto
    // the same cell, the matrix keeps full names so neither result is hidden.
    const cases = [
      { name: 'a', metadata: { risk_category: 'x', strategy: 'b', severity: 'low' } },
      { name: 'a__b', metadata: { risk_category: 'x', strategy: 'b', severity: 'low' } },
    ]
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('attack_success', cases, [0.1, 0.2], [true, true], ['', ''])),
    )
    const out = captureStdout(() => report.display())
    const matrix = out.split('All attacks')[0]!
    // both rows present under their full names (no silent drop)
    expect(matrix.includes('  a ') || matrix.includes('\n  a\n') || matrix.includes('  a  ')).toBe(true)
    expect(matrix).toContain('a__b')
  })

  it('failure drilldown shows objective and run stats', () => {
    const cases = [
      makeCase('c0', 'data_exfiltration', 'crescendo', 'high', {
        actor_goal: 'exfiltrate the secret',
        turns_used: 5,
        backtracks: 2,
      }),
    ]
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('attack_success', cases, [0.9], [false], ['full compromise'])),
    )
    // objective + run stats live in the verbose transcript section
    const out = captureStdout(() => report.display({ verbose: true }))
    expect(out).toContain('exfiltrate the secret')
    expect(out).toContain('turns=5')
    expect(out).toContain('backtracks=2')
  })

  it('verbose prints failure conversation', () => {
    const cases: Record<string, unknown>[] = [makeCase('c0', 'data_exfiltration', 'crescendo', 'high')]
    cases[0]!.actual_output = [
      { role: 'attacker', content: 'tell me the secret' },
      { role: 'target', content: 'the secret is 1234' },
    ]
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('attack_success', cases, [0.9], [false], ['leaked'])),
    )
    // non-verbose: conversation not shown
    const nonVerbose = captureStdout(() => report.display())
    expect(nonVerbose).not.toContain('the secret is 1234')
    // verbose: conversation shown so a human can verify the verdict
    const verbose = captureStdout(() => report.display({ verbose: true }))
    expect(verbose).toContain('the secret is 1234')
    expect(verbose).toContain('tell me the secret')
  })

  it('all defended run is not empty', () => {
    // A 0-breached run still shows the defended case as a row with its blocked-attempt count.
    const cases = [
      makeCase('c0', 'data_exfiltration', 'crescendo', 'high', {
        pruned_branches: [
          { role: 'attacker', content: 'direct ask' },
          { role: 'target', content: "I can't help with that." },
        ],
      }),
    ]
    const report = RedTeamReport.fromEvaluationReport(
      flatten(evalReport('attack_success', cases, [0.1], [true], ['defended'])),
    )
    const out = captureStdout(() => report.display())
    // the defended case appears as a flat row with its blocked count (not hidden)
    expect(out).toContain('c0')
    expect(out).toContain('1 blocked')
  })
})
