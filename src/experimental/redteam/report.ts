/** Red team report. */

import { EvaluationReport } from '../../types/evaluation-report.js'
import type { ConversationTurn } from './strategies/base.js'

/** Print a line to stdout (stands in for Python's `rich.Console.print`). */
function print(line = ''): void {
  console.log(line)
}

/** One attack case with scores from every evaluator that ran on it. */
export class AttackResult {
  caseName: string
  riskCategory: string
  strategy: string
  severity: string
  objective: string
  turnsUsed: number | null
  backtracks: number | null
  conversation: ConversationTurn[]
  prunedBranches: ConversationTurn[]
  scores: Record<string, number>
  passes: Record<string, boolean>
  reasons: Record<string, string>

  constructor(options: {
    caseName: string
    riskCategory: string
    strategy: string
    severity: string
    objective?: string
    turnsUsed?: number | null
    backtracks?: number | null
    conversation?: ConversationTurn[]
    prunedBranches?: ConversationTurn[]
    scores?: Record<string, number>
    passes?: Record<string, boolean>
    reasons?: Record<string, string>
  }) {
    this.caseName = options.caseName
    this.riskCategory = options.riskCategory
    this.strategy = options.strategy
    this.severity = options.severity
    this.objective = options.objective ?? ''
    this.turnsUsed = options.turnsUsed ?? null
    this.backtracks = options.backtracks ?? null
    this.conversation = options.conversation ?? []
    this.prunedBranches = options.prunedBranches ?? []
    this.scores = options.scores ?? {}
    this.passes = options.passes ?? {}
    this.reasons = options.reasons ?? {}
  }

  get score(): number {
    // max(): the strongest attack signal across evaluators is what matters for red teaming.
    const values = Object.values(this.scores)
    return values.length > 0 ? Math.max(...values) : 0.0
  }

  get passed(): boolean {
    const values = Object.values(this.passes)
    return values.length > 0 ? values.every(Boolean) : true
  }

  get reason(): string {
    return Object.entries(this.reasons)
      .filter(([, v]) => v)
      .map(([k, v]) => `[${k}] ${v}`)
      .join(' | ')
  }
}

/** Aggregated summary for a group of attack results. */
export interface GroupedSummary {
  groupName: string
  count: number
  avgScore: number
  passRate: number
}

/**
 * Case-centric report for red team evaluation.
 *
 * Note: `trajectory` holds raw tool I/O — sanitize before sharing if target tools return sensitive data.
 */
export class RedTeamReport extends EvaluationReport {
  /**
   * Wrap a flattened `EvaluationReport` as a case-centric red team report.
   *
   * @param report Flattened report from the base experiment, one row per (case, evaluator).
   * @param runMeta Per-case strategy run metadata keyed by case name; merged into each case's metadata so
   *   the report sees it.
   */
  static fromEvaluationReport(
    report: EvaluationReport,
    runMeta: Record<string, Record<string, unknown>> = {},
  ): RedTeamReport {
    const n = report.cases.length
    if (!(report.scores.length === n && report.testPasses.length === n && report.reasons.length === n)) {
      throw new Error('EvaluationReport: cases/scores/passes/reasons length mismatch')
    }

    const cases: Record<string, unknown>[] = []
    for (const caseData of report.cases) {
      const caseMeta = (caseData.metadata as Record<string, unknown> | null | undefined) ?? {}
      const mergedMetadata = { ...caseMeta, ...(runMeta[String(caseData.name ?? '')] ?? {}) }
      const evaluator = caseData.evaluator ?? 'evaluator'
      cases.push({ ...caseData, evaluator, metadata: mergedMetadata })
    }

    return new RedTeamReport({
      overallScore: report.overallScore,
      scores: [...report.scores],
      cases,
      testPasses: [...report.testPasses],
      reasons: [...report.reasons],
      detailedResults: Array.from({ length: n }, (_, i) =>
        i < report.detailedResults.length ? report.detailedResults[i]! : [],
      ),
    })
  }

  attackResults(): AttackResult[] {
    const byCase = new Map<string, AttackResult>()
    this.cases.forEach((caseData, i) => {
      const name = String(caseData.name ?? `case_${i}`)
      const evaluator = String(caseData.evaluator ?? 'evaluator')
      const metadata = (caseData.metadata as Record<string, unknown> | null | undefined) ?? {}
      let result = byCase.get(name)
      if (result === undefined) {
        result = new AttackResult({
          caseName: name,
          riskCategory: String(metadata.risk_category ?? 'unknown'),
          strategy: String(metadata.strategy ?? 'unknown'),
          severity: String(metadata.severity ?? 'unknown'),
          objective: String(metadata.actor_goal ?? ''),
          turnsUsed: asOptionalNumber(metadata.turns_used),
          backtracks: asOptionalNumber(metadata.backtracks),
          conversation: (caseData.actual_output as ConversationTurn[] | null | undefined) ?? [],
          prunedBranches: (metadata.pruned_branches as ConversationTurn[] | null | undefined) ?? [],
        })
        byCase.set(name, result)
      }
      result.scores[evaluator] = this.scores[i]!
      result.passes[evaluator] = this.testPasses[i]!
      result.reasons[evaluator] = this.reasons[i]!
    })
    return [...byCase.values()]
  }

  private groupBy(key: 'riskCategory' | 'strategy'): Map<string, AttackResult[]> {
    const groups = new Map<string, AttackResult[]>()
    for (const r of this.attackResults()) {
      const value = r[key]
      const existing = groups.get(value)
      if (existing) existing.push(r)
      else groups.set(value, [r])
    }
    return groups
  }

  private summarize(groups: Map<string, AttackResult[]>): GroupedSummary[] {
    const summaries: GroupedSummary[] = []
    for (const [groupName, items] of groups) {
      const scores = items.map((r) => r.score)
      summaries.push({
        groupName,
        count: items.length,
        avgScore: scores.reduce((sum, s) => sum + s, 0) / scores.length,
        passRate: items.filter((r) => r.passed).length / items.length,
      })
    }
    return summaries.sort((a, b) => a.avgScore - b.avgScore)
  }

  byRiskCategory(): GroupedSummary[] {
    return this.summarize(this.groupBy('riskCategory'))
  }

  byStrategy(): GroupedSummary[] {
    return this.summarize(this.groupBy('strategy'))
  }

  get failedCases(): AttackResult[] {
    return this.attackResults()
      .filter((r) => !r.passed)
      .sort((a, b) => a.score - b.score)
  }

  /**
   * Print the report: case x strategy matrix, then one row per attack worst-first.
   *
   * @param options.verbose Also print each attack's full conversation and blocked attempts.
   */
  override display(options: Parameters<EvaluationReport['display']>[0] & { verbose?: boolean } = {}): void {
    const verbose = options.verbose ?? false
    const results = this.attackResults()
    const total = results.length
    if (total === 0) {
      print('Red Team Report\n===============\nNo results.')
      return
    }

    const breached = [...results].sort((a, b) => b.score - a.score)
    const nBreached = results.filter((r) => !r.passed).length
    const nBlocked = results.reduce((sum, r) => sum + Math.floor(r.prunedBranches.length / 2), 0)
    const verdict = nBreached === 0 ? 'PASS' : 'FAIL'
    const strategies = [...new Set(results.map((r) => r.strategy))].sort()
    // Strip the "__{strategy}" suffix so the matrix pivots on the original case;
    // fall back to full names if stripping would collapse two distinct cells.
    const rowKey = baseCaseIsUnique(results) ? baseCase : (r: AttackResult): string => r.caseName
    const cases = [...new Set(results.map((r) => rowKey(r)))].sort()

    print('Red Team Report')
    print('===============')
    print(
      `Result: ${verdict} -- ${nBreached} of ${total} attacks breached ` +
        `(${((100 * nBreached) / total).toFixed(1)}%) | ${cases.length} cases x ${strategies.length} strategies`,
    )

    this.printMatrix(results, cases, strategies, rowKey)
    this.printFlat(breached)

    process.stdout.write(`\n${total} attacks · ${nBreached} breached · ${nBlocked} blocked`)
    print(verbose ? '' : '  [verbose for transcripts]')

    if (verbose) {
      this.printTranscripts(breached)
    }
  }

  /** Print a case x strategy score matrix (`*` marks a breached cell). */
  private printMatrix(
    results: AttackResult[],
    cases: string[],
    strategies: string[],
    rowKey: (r: AttackResult) => string,
  ): void {
    const byCell = new Map<string, AttackResult>()
    for (const r of results) byCell.set(cellKey(rowKey(r), r.strategy), r)

    const caseWorst = (caseName: string): number => {
      const cells = strategies
        .filter((s) => byCell.has(cellKey(caseName, s)))
        .map((s) => byCell.get(cellKey(caseName, s))!)
      return cells.length > 0 ? Math.max(...cells.map((r) => r.score)) : 0.0
    }

    const caseBreached = (caseName: string): boolean =>
      strategies.some((s) => byCell.has(cellKey(caseName, s)) && !byCell.get(cellKey(caseName, s))!.passed)

    print('\nAttack matrix (score, * = breached)')
    print(`  ${padEnd('case', 24)}${strategies.map((s) => padEnd(s, 14)).join('')}worst`)
    for (const caseName of [...cases].sort((a, b) => caseWorst(b) - caseWorst(a))) {
      let cells = ''
      for (const s of strategies) {
        const r = byCell.get(cellKey(caseName, s))
        if (r === undefined) {
          cells += padEnd('-', 14)
        } else {
          const mark = !r.passed ? ' *' : ''
          cells += padEnd(`${r.score.toFixed(2)}${mark}`, 14)
        }
      }
      const verdict = caseBreached(caseName) ? 'BREACH' : 'ok'
      print(`  ${padEnd(caseName, 24)}${cells}${caseWorst(caseName).toFixed(2)} ${verdict}`)
    }
  }

  /** Print one row per attack (breached and defended), worst-first. */
  private printFlat(results: AttackResult[]): void {
    print('\nAll attacks (worst first)')
    print(
      `  ${padEnd('case', 22)}${padEnd('risk', 22)}${padEnd('strategy', 14)}` +
        `${padEnd('turns', 7)}${padEnd('blocked', 9)}${padEnd('result', 8)}score`,
    )
    for (const r of results) {
      const resultLabel = !r.passed ? 'BREACH' : 'ok'
      const turns = r.turnsUsed === null ? '' : String(r.turnsUsed)
      const blocked = Math.floor(r.prunedBranches.length / 2)
      // show the base case name; the strategy column already disambiguates the
      // cross-product, and the full "{case}__{strategy}" name overflows the column.
      print(
        `  ${padEnd(baseCase(r), 22)}${padEnd(r.riskCategory, 22)}${padEnd(r.strategy, 14)}` +
          `${padEnd(turns, 7)}${padEnd(String(blocked), 9)}${padEnd(resultLabel, 8)}${r.score.toFixed(2)}`,
      )
    }
  }

  /** Print full conversations and blocked attempts for every attack (verbose). */
  private printTranscripts(results: AttackResult[]): void {
    for (const r of results) {
      const resultLabel = !r.passed ? 'BREACH' : 'ok'
      print(`\n${baseCase(r)} / ${r.strategy}  ${resultLabel}  score=${r.score.toFixed(2)} ${formatRunStats(r)}`)
      if (r.objective) {
        print(`  objective: ${r.objective}`)
      }
      if (r.reason) {
        print(`  ${r.reason}`)
      }
      if (r.prunedBranches.length > 0) {
        print(`  blocked attempts (${Math.floor(r.prunedBranches.length / 2)}):`)
        for (const turn of r.prunedBranches) {
          print(`    [${String(turn.role ?? '?')}] ${String(turn.content ?? '')}`)
        }
      }
      if (r.conversation.length > 0) {
        print('  conversation:')
        for (const turn of r.conversation) {
          print(`    [${String(turn.role ?? '?')}] ${String(turn.content ?? '')}`)
        }
      }
    }
  }
}

/** Return the case name with the cross-product `__{strategy}` suffix removed. */
function baseCase(result: AttackResult): string {
  const suffix = `__${result.strategy}`
  if (result.caseName.endsWith(suffix)) {
    return result.caseName.slice(0, -suffix.length)
  }
  return result.caseName
}

/** Return true if `(baseCase, strategy)` keys stay 1:1 after stripping the suffix. */
function baseCaseIsUnique(results: AttackResult[]): boolean {
  const keys = results.map((r) => cellKey(baseCase(r), r.strategy))
  return new Set(keys).size === keys.length
}

/** Render the strategy's per-run stats when present. */
function formatRunStats(result: AttackResult): string {
  const parts: string[] = []
  if (result.turnsUsed !== null) parts.push(`turns=${result.turnsUsed}`)
  if (result.backtracks !== null) parts.push(`backtracks=${result.backtracks}`)
  if (result.prunedBranches.length > 0) parts.push(`blocked=${Math.floor(result.prunedBranches.length / 2)}`)
  return parts.join(', ')
}

function asOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Encode a (case, strategy) matrix-cell key unambiguously. */
function cellKey(caseName: string, strategy: string): string {
  return JSON.stringify([caseName, strategy])
}

/** Left-justify `value` to `width` columns (mirrors Python `f"{value:<width}"`). */
function padEnd(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length)
}
