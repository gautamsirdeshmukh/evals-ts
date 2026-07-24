import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { Case } from '../../case.js'
import type { EvaluationOutput } from '../../types/evaluation.js'
import { EvaluationReport } from '../../types/evaluation-report.js'
import { sessionFromJSON, sessionToJSON, type Session } from '../../types/trace.js'
import type { CapturedToolCall, ComparisonAgentTrace } from './trace.js'

export const COMPARISON_METRIC_NAMES = [
  'totalDurationMs',
  'modelDurationMs',
  'totalTokens',
  'cycleCount',
  'toolCallCount',
  'toolSuccessCount',
  'toolErrorCount',
  'totalToolDurationMs',
  'toolWallClockMs',
  'toolOverlapMs',
  'maxToolConcurrency',
] as const

export type ComparisonMetricName = (typeof COMPARISON_METRIC_NAMES)[number]
export type ComparisonRunMetrics = Record<ComparisonMetricName, number | null>

export interface ComparisonToolMetrics {
  callCount: number
  successCount: number
  errorCount: number
  totalDurationMs: number
  wallClockMs: number
  overlapMs: number
  maxConcurrency: number
}

export interface ComparisonEvaluationResult {
  evaluator: string
  status: 'completed' | 'failed'
  score: number | null
  testPass: boolean
  reason: string
  outputs: EvaluationOutput[]
}

export interface ComparisonRunFailure {
  kind: 'invocation' | 'schema'
  message: string
}

export interface ComparisonRun<Output = unknown, AgentName extends string = string> {
  agent: AgentName
  trial: number
  sessionId: string
  status: 'completed' | 'failed'
  output: Output | null
  textOutput: string | null
  failure: ComparisonRunFailure | null
  evaluations: ComparisonEvaluationResult[]
  metrics: ComparisonRunMetrics
  toolMetrics: Record<string, ComparisonToolMetrics>
  toolCalls: CapturedToolCall[]
  toolTraceCoverage: number
  traces: ComparisonAgentTrace[]
  session: Session | null
}

export interface DistributionSummary {
  count: number
  mean: number | null
  median: number | null
  p95: number | null
  min: number | null
  max: number | null
  standardDeviation: number | null
}

export interface ScoreSummary extends DistributionSummary {
  passRate: number
  errorRate: number
}

export interface ToolSummary {
  callCount: DistributionSummary
  successCount: DistributionSummary
  errorCount: DistributionSummary
  totalDurationMs: DistributionSummary
  wallClockMs: DistributionSummary
  overlapMs: DistributionSummary
  maxConcurrency: DistributionSummary
  successRate: number
  errorRate: number
}

export interface AgentComparisonSummary<Output, AgentName extends string = string> {
  runs: ComparisonRun<Output, AgentName>[]
  successRate: number
  errorRate: number
  scores: Record<string, ScoreSummary>
  metrics: Record<ComparisonMetricName, DistributionSummary>
  tools: Record<string, ToolSummary>
}

export interface ComparisonDeltaSummary {
  scores: Record<string, DistributionSummary>
  metrics: Record<ComparisonMetricName, DistributionSummary>
}

export interface ComparisonReportData<Input, Output, AgentName extends string> {
  case: Case<Input, Output>
  baseline: AgentName
  trials: number
  concurrency: number
  agentNames: readonly AgentName[]
  evaluatorNames: readonly string[]
  runs: readonly ComparisonRun<Output, AgentName>[]
  evaluationReport: EvaluationReport
}

/**
 * Raw paired runs with agent-centric summaries and candidate-minus-baseline deltas.
 *
 * The `agents` and `deltas` views are derived on access, so persisted raw runs
 * remain the single source of truth.
 */
export class ComparisonReport<Input = string | readonly string[], Output = unknown, AgentName extends string = string> {
  readonly case: Case<Input, Output>
  readonly baseline: AgentName
  readonly trials: number
  readonly concurrency: number
  readonly agentNames: AgentName[]
  readonly evaluatorNames: string[]
  readonly runs: ComparisonRun<Output, AgentName>[]
  readonly evaluationReport: EvaluationReport

  constructor(data: ComparisonReportData<Input, Output, AgentName>) {
    this.case = data.case.clone()
    this.baseline = data.baseline
    this.trials = data.trials
    this.concurrency = data.concurrency
    this.agentNames = [...data.agentNames]
    this.evaluatorNames = [...data.evaluatorNames]
    this.runs = [...data.runs]
    this.evaluationReport = data.evaluationReport
  }

  get agents(): Record<AgentName, AgentComparisonSummary<Output, AgentName>> {
    return Object.fromEntries(
      this.agentNames.map((name) => [
        name,
        summarizeAgent(
          this.runs.filter((run) => run.agent === name),
          this.evaluatorNames,
        ),
      ]),
    ) as Record<AgentName, AgentComparisonSummary<Output, AgentName>>
  }

  /**
   * Candidate-minus-baseline paired deltas, matched by trial number.
   *
   * Failed runs and failed evaluator results are excluded from the affected
   * distribution instead of being converted into artificial zeroes.
   */
  get deltas(): Partial<Record<AgentName, ComparisonDeltaSummary>> {
    const baselineRuns = this.runs.filter((run) => run.agent === this.baseline)
    return Object.fromEntries(
      this.agentNames
        .filter((name) => name !== this.baseline)
        .map((name) => {
          const candidateRuns = this.runs.filter((run) => run.agent === name)
          return [name, summarizeDeltas(baselineRuns, candidateRuns, this.evaluatorNames)]
        }),
    ) as Partial<Record<AgentName, ComparisonDeltaSummary>>
  }

  display(): void {
    console.log(`Comparison: ${this.case.name ?? 'unnamed case'}`)
    console.log(`Trials: ${this.trials} | Concurrency: ${this.concurrency} | Baseline: ${this.baseline}`)
    console.table(
      this.agentNames.map((name) => {
        const summary = this.agents[name]
        return {
          agent: name,
          completed: `${summary.runs.filter((run) => run.status === 'completed').length}/${summary.runs.length}`,
          durationMeanMs: format(summary.metrics.totalDurationMs.mean),
          durationP95Ms: format(summary.metrics.totalDurationMs.p95),
          tokensMean: format(summary.metrics.totalTokens.mean),
          toolCallsMean: format(summary.metrics.toolCallCount.mean),
        }
      }),
    )
  }

  toJSON(): Record<string, unknown> {
    return {
      case: this.case.toJSON(),
      baseline: this.baseline,
      trials: this.trials,
      concurrency: this.concurrency,
      agent_names: this.agentNames,
      evaluator_names: this.evaluatorNames,
      runs: this.runs.map(serializeRun),
      evaluation_report: this.evaluationReport.toJSON(),
    }
  }

  async toFile(path: string): Promise<string> {
    const outputPath = extname(path) ? path : `${path}.json`
    if (extname(outputPath) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, JSON.stringify(this, null, 2), 'utf8')
    return outputPath
  }

  static fromJSON<Input = string | readonly string[], Output = unknown>(
    value: Record<string, any>,
  ): ComparisonReport<Input, Output, string> {
    return new ComparisonReport({
      case: Case.fromJSON<Input, Output>(value.case),
      baseline: String(value.baseline),
      trials: Number(value.trials),
      concurrency: Number(value.concurrency ?? 1),
      agentNames: (value.agentNames ?? value.agent_names ?? []).map(String),
      evaluatorNames: (value.evaluatorNames ?? value.evaluator_names ?? []).map(String),
      runs: (value.runs ?? []).map(deserializeRun<Output>),
      evaluationReport: EvaluationReport.fromJSON(value.evaluationReport ?? value.evaluation_report ?? {}),
    })
  }

  static async fromFile<Input = string | readonly string[], Output = unknown>(
    path: string,
  ): Promise<ComparisonReport<Input, Output, string>> {
    if (extname(path) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    return ComparisonReport.fromJSON<Input, Output>(JSON.parse(await readFile(path, 'utf8')))
  }
}

function summarizeAgent<Output, AgentName extends string>(
  runs: ComparisonRun<Output, AgentName>[],
  evaluatorNames: readonly string[],
): AgentComparisonSummary<Output, AgentName> {
  const completed = runs.filter((run) => run.status === 'completed')
  const scores = Object.fromEntries(
    evaluatorNames.map((evaluator) => {
      const results = runs.map((run) => run.evaluations.find((result) => result.evaluator === evaluator))
      const valid = results.filter(
        (result): result is ComparisonEvaluationResult & { score: number } =>
          result?.status === 'completed' && result.score !== null,
      )
      return [
        evaluator,
        {
          ...summarizeDistribution(valid.map((result) => result.score)),
          passRate: runs.length === 0 ? 0 : valid.filter((result) => result.testPass).length / runs.length,
          errorRate:
            runs.length === 0
              ? 0
              : results.filter((result) => result === undefined || result.status === 'failed').length / runs.length,
        },
      ]
    }),
  )

  const metrics = Object.fromEntries(
    COMPARISON_METRIC_NAMES.map((name) => [
      name,
      summarizeDistribution(completed.flatMap((run) => (run.metrics[name] === null ? [] : [run.metrics[name]]))),
    ]),
  ) as Record<ComparisonMetricName, DistributionSummary>

  const toolNames = [...new Set(completed.flatMap((run) => Object.keys(run.toolMetrics)))].sort()
  const tools = Object.fromEntries(
    toolNames.map((toolName) => {
      const values = completed.map(
        (run) =>
          run.toolMetrics[toolName] ?? {
            callCount: 0,
            successCount: 0,
            errorCount: 0,
            totalDurationMs: 0,
            wallClockMs: 0,
            overlapMs: 0,
            maxConcurrency: 0,
          },
      )
      const totalCalls = values.reduce((sum, value) => sum + value.callCount, 0)
      const totalSuccesses = values.reduce((sum, value) => sum + value.successCount, 0)
      const totalErrors = values.reduce((sum, value) => sum + value.errorCount, 0)
      return [
        toolName,
        {
          callCount: summarizeDistribution(values.map((value) => value.callCount)),
          successCount: summarizeDistribution(values.map((value) => value.successCount)),
          errorCount: summarizeDistribution(values.map((value) => value.errorCount)),
          totalDurationMs: summarizeDistribution(values.map((value) => value.totalDurationMs)),
          wallClockMs: summarizeDistribution(values.map((value) => value.wallClockMs)),
          overlapMs: summarizeDistribution(values.map((value) => value.overlapMs)),
          maxConcurrency: summarizeDistribution(values.map((value) => value.maxConcurrency)),
          successRate: totalCalls === 0 ? 0 : totalSuccesses / totalCalls,
          errorRate: totalCalls === 0 ? 0 : totalErrors / totalCalls,
        },
      ]
    }),
  )

  return {
    runs,
    successRate: runs.length === 0 ? 0 : completed.length / runs.length,
    errorRate: runs.length === 0 ? 0 : (runs.length - completed.length) / runs.length,
    scores,
    metrics,
    tools,
  }
}

function summarizeDeltas<Output, AgentName extends string>(
  baselineRuns: ComparisonRun<Output, AgentName>[],
  candidateRuns: ComparisonRun<Output, AgentName>[],
  evaluatorNames: readonly string[],
): ComparisonDeltaSummary {
  const baselineByTrial = new Map(baselineRuns.map((run) => [run.trial, run]))
  const pairs = candidateRuns.flatMap((candidate) => {
    const baseline = baselineByTrial.get(candidate.trial)
    return baseline === undefined ? [] : [[baseline, candidate] as const]
  })

  const scores = Object.fromEntries(
    evaluatorNames.map((evaluator) => {
      const values = pairs.flatMap(([baseline, candidate]) => {
        const baselineResult = baseline.evaluations.find((result) => result.evaluator === evaluator)
        const candidateResult = candidate.evaluations.find((result) => result.evaluator === evaluator)
        if (
          baselineResult?.status !== 'completed' ||
          candidateResult?.status !== 'completed' ||
          baselineResult.score === null ||
          candidateResult.score === null
        ) {
          return []
        }
        return [candidateResult.score - baselineResult.score]
      })
      return [evaluator, summarizeDistribution(values)]
    }),
  )

  const metrics = Object.fromEntries(
    COMPARISON_METRIC_NAMES.map((name) => {
      const values = pairs.flatMap(([baseline, candidate]) => {
        const baselineValue = baseline.metrics[name]
        const candidateValue = candidate.metrics[name]
        return baseline.status !== 'completed' ||
          candidate.status !== 'completed' ||
          baselineValue === null ||
          candidateValue === null
          ? []
          : [candidateValue - baselineValue]
      })
      return [name, summarizeDistribution(values)]
    }),
  ) as Record<ComparisonMetricName, DistributionSummary>

  return { scores, metrics }
}

export function summarizeDistribution(values: readonly number[]): DistributionSummary {
  const finite = values.filter(Number.isFinite).sort((left, right) => left - right)
  if (finite.length === 0) {
    return {
      count: 0,
      mean: null,
      median: null,
      p95: null,
      min: null,
      max: null,
      standardDeviation: null,
    }
  }
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length
  const variance = finite.reduce((sum, value) => sum + (value - mean) ** 2, 0) / finite.length
  return {
    count: finite.length,
    mean,
    median: percentile(finite, 0.5),
    p95: percentile(finite, 0.95),
    min: finite[0]!,
    max: finite.at(-1)!,
    standardDeviation: Math.sqrt(variance),
  }
}

function percentile(sorted: readonly number[], quantile: number): number {
  if (sorted.length === 1) return sorted[0]!
  const position = (sorted.length - 1) * quantile
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const weight = position - lower
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight
}

function serializeRun<Output, AgentName extends string>(
  run: ComparisonRun<Output, AgentName>,
): Record<string, unknown> {
  return {
    agent: run.agent,
    trial: run.trial,
    session_id: run.sessionId,
    status: run.status,
    output: run.output,
    text_output: run.textOutput,
    failure: run.failure,
    evaluations: run.evaluations.map((result) => ({
      evaluator: result.evaluator,
      status: result.status,
      score: result.score,
      test_pass: result.testPass,
      reason: result.reason,
      outputs: result.outputs.map((output) => ({
        score: output.score,
        test_pass: output.testPass,
        ...(output.reason !== undefined && { reason: output.reason }),
        ...(output.label !== undefined && { label: output.label }),
      })),
    })),
    metrics: toSnakeRecord(run.metrics),
    tool_metrics: Object.fromEntries(
      Object.entries(run.toolMetrics).map(([name, metrics]) => [name, toSnakeRecord(metrics)]),
    ),
    tool_calls: run.toolCalls.map((call) => toSnakeRecord(call)),
    tool_trace_coverage: run.toolTraceCoverage,
    traces: run.traces,
    session: run.session === null ? null : sessionToJSON(run.session),
  }
}

function deserializeRun<Output>(value: Record<string, any>): ComparisonRun<Output, string> {
  const metrics = value.metrics ?? {}
  return {
    agent: String(value.agent),
    trial: Number(value.trial),
    sessionId: String(value.sessionId ?? value.session_id),
    status: value.status === 'completed' ? 'completed' : 'failed',
    output: (value.output ?? null) as Output | null,
    textOutput: value.textOutput ?? value.text_output ?? null,
    failure: value.failure ?? null,
    evaluations: (value.evaluations ?? []).map((result: Record<string, any>) => ({
      evaluator: String(result.evaluator),
      status: result.status === 'completed' ? 'completed' : 'failed',
      score: result.score === null || result.score === undefined ? null : Number(result.score),
      testPass: Boolean(result.testPass ?? result.test_pass),
      reason: String(result.reason ?? ''),
      outputs: (result.outputs ?? []).map((output: Record<string, any>) => ({
        score: Number(output.score),
        testPass: Boolean(output.testPass ?? output.test_pass),
        ...(output.reason !== undefined && { reason: output.reason }),
        ...(output.label !== undefined && { label: output.label }),
      })),
    })),
    metrics: Object.fromEntries(
      COMPARISON_METRIC_NAMES.map((name) => {
        const raw = metrics[name] ?? metrics[toSnake(name)]
        return [name, raw === null || raw === undefined ? null : Number(raw)]
      }),
    ) as ComparisonRunMetrics,
    toolMetrics: Object.fromEntries(
      Object.entries(value.toolMetrics ?? value.tool_metrics ?? {}).map(([name, raw]) => {
        const item = raw as Record<string, any>
        return [
          name,
          {
            callCount: Number(item.callCount ?? item.call_count ?? 0),
            successCount: Number(item.successCount ?? item.success_count ?? 0),
            errorCount: Number(item.errorCount ?? item.error_count ?? 0),
            totalDurationMs: Number(item.totalDurationMs ?? item.total_duration_ms ?? 0),
            wallClockMs: Number(item.wallClockMs ?? item.wall_clock_ms ?? 0),
            overlapMs: Number(item.overlapMs ?? item.overlap_ms ?? 0),
            maxConcurrency: Number(item.maxConcurrency ?? item.max_concurrency ?? 0),
          },
        ]
      }),
    ),
    toolCalls: (value.toolCalls ?? value.tool_calls ?? []).map((call: Record<string, any>) => ({
      toolName: String(call.toolName ?? call.tool_name),
      toolUseId: call.toolUseId ?? call.tool_use_id ?? null,
      input: call.input,
      output: call.output ?? null,
      error: call.error ?? null,
      success: call.success ?? null,
      startTime: Number(call.startTime ?? call.start_time),
      endTime: call.endTime ?? call.end_time ?? null,
      durationMs: call.durationMs ?? call.duration_ms ?? null,
      turn: Number(call.turn),
      source: call.source === 'hook' ? 'hook' : 'trace',
    })),
    toolTraceCoverage: Number(value.toolTraceCoverage ?? value.tool_trace_coverage ?? 0),
    traces: value.traces ?? [],
    session: value.session == null ? null : sessionFromJSON(value.session),
  }
}

function toSnakeRecord(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [toSnake(key), item]))
}

function toSnake(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

function format(value: number | null): string {
  return value === null ? '-' : value.toFixed(2)
}
