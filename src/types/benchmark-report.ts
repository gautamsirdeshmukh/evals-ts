import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import type { BenchmarkTargetResult, MeasurementUnits } from '../benchmark.js'
import { Case } from '../case.js'
import type { EnvironmentState, EvaluationOutput, Interaction, SerializedEvaluationOutput } from './evaluation.js'
import { evaluationOutputFromJSON, evaluationOutputToJSON } from './evaluation.js'

/** Aggregate result from one evaluator for one benchmark trial. */
export interface BenchmarkEvaluationResult {
  evaluator: string
  score: number
  testPass: boolean
  reason: string
  outputs: EvaluationOutput[]
}

interface BenchmarkTrialBase<TargetName extends string> {
  target: TargetName
  caseName: string
  iteration: number
  sessionId: string
  evaluations: BenchmarkEvaluationResult[]
}

/** A completed or failed target invocation. */
export type BenchmarkTrial<
  Output,
  Units extends MeasurementUnits = MeasurementUnits,
  TargetName extends string = string,
> =
  | (BenchmarkTrialBase<TargetName> & {
      status: 'completed'
      result: BenchmarkTargetResult<Output, Units>
    })
  | (BenchmarkTrialBase<TargetName> & {
      status: 'failed'
      error: string
    })

/** Summary statistics for a scalar measurement or paired delta. */
export interface DistributionSummary {
  count: number
  min: number
  mean: number
  p50: number
  p95: number
  max: number
}

/** Mean score and pass rate for one evaluator. */
export interface EvaluationSummary {
  meanScore: number
  passRate: number
}

/** Aggregate quality across trials and evaluators. */
export interface QualitySummary extends EvaluationSummary {
  evaluators: Record<string, EvaluationSummary>
}

/** Derived view of one target's trials. */
export interface BenchmarkTargetReport<
  Output,
  Units extends MeasurementUnits = MeasurementUnits,
  TargetName extends string = string,
> {
  trials: BenchmarkTrial<Output, Units, TargetName>[]
  quality?: QualitySummary
  measurements: Partial<Record<keyof Units, DistributionSummary>>
}

/** Pairwise win, tie, and loss counts. */
export interface PairwiseOutcomes {
  wins: number
  ties: number
  losses: number
}

/** Paired quality change for one evaluator or the aggregate quality score. */
export interface EvaluationComparison {
  meanScoreDelta: number
  passRateDelta: number
  outcomes: PairwiseOutcomes
}

/** Paired quality change overall and by evaluator. */
export interface QualityComparison extends EvaluationComparison {
  evaluators: Record<string, EvaluationComparison>
}

/** Distribution of paired measurement deltas and relative change in the paired means. */
export interface MeasurementComparison {
  delta: DistributionSummary
  meanPercentChange: number | null
}

/** Comparison of a candidate target against a baseline. */
export interface BenchmarkComparison<
  Units extends MeasurementUnits = MeasurementUnits,
  TargetName extends string = string,
> {
  baseline: TargetName
  candidate: TargetName
  quality?: QualityComparison
  measurements: Partial<Record<keyof Units, MeasurementComparison>>
}

/** Data required to construct a {@link BenchmarkReport}. */
export interface BenchmarkReportData<
  Input,
  Output,
  Units extends MeasurementUnits = MeasurementUnits,
  TargetName extends string = string,
> {
  name: string
  baseline?: TargetName
  iterations: number
  warmupIterations: number
  concurrency: number
  measurementUnits: Units
  cases: readonly Case<Input, Output>[]
  trials: readonly BenchmarkTrial<Output, Units, TargetName>[]
}

/**
 * Raw benchmark trials with computed target summaries and paired comparisons.
 *
 * Only cases and trials are persisted as result data. Summaries returned by
 * {@link target} and {@link compare} are derived so they cannot become stale.
 */
export class BenchmarkReport<
  Input = unknown,
  Output = unknown,
  Units extends MeasurementUnits = MeasurementUnits,
  TargetName extends string = string,
> {
  readonly name: string
  readonly baseline: TargetName | undefined
  readonly iterations: number
  readonly warmupIterations: number
  readonly concurrency: number
  readonly measurementUnits: Units
  readonly cases: Case<Input, Output>[]
  readonly trials: BenchmarkTrial<Output, Units, TargetName>[]

  constructor(data: BenchmarkReportData<Input, Output, Units, TargetName>) {
    this.name = data.name
    this.baseline = data.baseline
    this.iterations = data.iterations
    this.warmupIterations = data.warmupIterations
    this.concurrency = data.concurrency
    this.measurementUnits = { ...data.measurementUnits }
    this.cases = data.cases.map((evaluationCase) => evaluationCase.clone())
    this.trials = [...data.trials]
  }

  /** Return summaries and raw trials for one target. */
  target(name: TargetName): BenchmarkTargetReport<Output, Units, TargetName> {
    const trials = this.trials.filter((trial) => trial.target === name)
    if (trials.length === 0) {
      throw new Error(`Unknown benchmark target ${JSON.stringify(name)}.`)
    }
    const quality = summarizeQuality(trials)
    const measurements: Partial<Record<keyof Units, DistributionSummary>> = {}
    for (const measurement of Object.keys(this.measurementUnits) as (keyof Units)[]) {
      const values = completedMeasurements(trials, measurement)
      if (values.length > 0) measurements[measurement] = summarizeDistribution(values)
    }
    return {
      trials,
      ...(quality !== undefined && { quality }),
      measurements,
    }
  }

  /**
   * Compare a candidate with the configured baseline or an explicit target.
   *
   * Deltas are always `candidate - baseline`. Trials are paired by case name
   * and iteration before any aggregate is calculated.
   */
  compare(candidate: TargetName, options: { against?: TargetName } = {}): BenchmarkComparison<Units, TargetName> {
    const baseline = options.against ?? this.baseline
    if (baseline === undefined) {
      throw new Error('No baseline target is configured. Pass `against` to compare().')
    }
    if (candidate === baseline) {
      throw new Error('Candidate and baseline targets must be different.')
    }
    const candidateTrials = this.target(candidate).trials
    const baselineTrials = this.target(baseline).trials
    const pairs = pairTrials(baselineTrials, candidateTrials)
    const quality = compareQuality(pairs)
    const measurements: Partial<Record<keyof Units, MeasurementComparison>> = {}

    for (const measurement of Object.keys(this.measurementUnits) as (keyof Units)[]) {
      const values = pairs.flatMap(([baselineTrial, candidateTrial]) => {
        const baselineValue = measurementValue(baselineTrial, measurement)
        const candidateValue = measurementValue(candidateTrial, measurement)
        return baselineValue === undefined || candidateValue === undefined
          ? []
          : [{ baseline: baselineValue, candidate: candidateValue }]
      })
      if (values.length === 0) continue
      const baselineMean = mean(values.map((value) => value.baseline))
      const candidateMean = mean(values.map((value) => value.candidate))
      measurements[measurement] = {
        delta: summarizeDistribution(values.map((value) => value.candidate - value.baseline)),
        meanPercentChange: baselineMean === 0 ? null : ((candidateMean - baselineMean) / Math.abs(baselineMean)) * 100,
      }
    }

    return {
      baseline,
      candidate,
      ...(quality !== undefined && { quality }),
      measurements,
    }
  }

  /** Print target summaries and baseline comparisons to the console. */
  display(): void {
    console.log(`Benchmark: ${this.name}`)
    console.log(
      `Iterations: ${this.iterations} measured, ${this.warmupIterations} warmup | Concurrency: ${this.concurrency}`,
    )
    if (this.baseline !== undefined) console.log(`Baseline: ${this.baseline}`)

    const names = [...new Set(this.trials.map((trial) => trial.target))]
    const rows = names.map((name) => {
      const target = this.target(name)
      const row: Record<string, string | number> = {
        target: name,
        quality: target.quality?.meanScore.toFixed(3) ?? '-',
        passRate: target.quality === undefined ? '-' : `${(target.quality.passRate * 100).toFixed(1)}%`,
      }
      for (const measurement of Object.keys(this.measurementUnits) as (keyof Units)[]) {
        const summary = target.measurements[measurement]
        const unit = this.measurementUnits[measurement]
        row[String(measurement)] =
          summary === undefined ? '-' : `${formatNumber(summary.mean)} ${unit} (p95 ${formatNumber(summary.p95)})`
      }
      return row
    })
    console.table(rows)

    if (this.baseline === undefined) return
    for (const candidate of names.filter((name) => name !== this.baseline)) {
      const comparison = this.compare(candidate)
      console.log(`${candidate} vs ${this.baseline}`)
      const comparisonRows: Record<string, string>[] = []
      for (const measurement of Object.keys(this.measurementUnits) as (keyof Units)[]) {
        const result = comparison.measurements[measurement]
        if (result === undefined) continue
        comparisonRows.push({
          measurement: String(measurement),
          meanDelta: formatSigned(result.delta.mean),
          meanPercentChange: result.meanPercentChange === null ? '-' : `${formatSigned(result.meanPercentChange)}%`,
          unit: this.measurementUnits[measurement]!,
        })
      }
      console.table(comparisonRows)
    }
  }

  /** Serialize the report using the package's snake_case JSON wire convention. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      ...(this.baseline !== undefined && { baseline: this.baseline }),
      iterations: this.iterations,
      warmup_iterations: this.warmupIterations,
      concurrency: this.concurrency,
      measurement_units: this.measurementUnits,
      cases: this.cases.map((evaluationCase) => evaluationCase.toJSON()),
      trials: this.trials.map(serializeTrial),
    }
  }

  async toFile(path: string): Promise<string> {
    const outputPath = extname(path) ? path : `${path}.json`
    if (extname(outputPath) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, JSON.stringify(this, null, 2), 'utf8')
    return outputPath
  }

  static fromJSON<Input = unknown, Output = unknown>(
    value: Record<string, any>,
  ): BenchmarkReport<Input, Output, MeasurementUnits, string> {
    return new BenchmarkReport({
      name: String(value.name),
      ...(value.baseline !== undefined && { baseline: String(value.baseline) }),
      iterations: Number(value.iterations),
      warmupIterations: Number(value.warmupIterations ?? value.warmup_iterations ?? 0),
      concurrency: Number(value.concurrency),
      measurementUnits: (value.measurementUnits ?? value.measurement_units ?? {}) as MeasurementUnits,
      cases: (value.cases ?? []).map((evaluationCase: Record<string, any>) =>
        Case.fromJSON<Input, Output>(evaluationCase),
      ),
      trials: (value.trials ?? []).map(deserializeTrial<Output>),
    })
  }

  static async fromFile<Input = unknown, Output = unknown>(
    path: string,
  ): Promise<BenchmarkReport<Input, Output, MeasurementUnits, string>> {
    if (extname(path) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    return BenchmarkReport.fromJSON<Input, Output>(JSON.parse(await readFile(path, 'utf8')))
  }
}

type TrialPair<Output, Units extends MeasurementUnits, TargetName extends string> = [
  BenchmarkTrial<Output, Units, TargetName>,
  BenchmarkTrial<Output, Units, TargetName>,
]

function summarizeQuality<Output, Units extends MeasurementUnits, TargetName extends string>(
  trials: BenchmarkTrial<Output, Units, TargetName>[],
): QualitySummary | undefined {
  const evaluations = trials.flatMap((trial) => trial.evaluations)
  if (evaluations.length === 0) return undefined

  const evaluators: Record<string, EvaluationSummary> = {}
  for (const evaluator of [...new Set(evaluations.map((result) => result.evaluator))]) {
    const results = evaluations.filter((result) => result.evaluator === evaluator)
    evaluators[evaluator] = {
      meanScore: mean(results.map((result) => result.score)),
      passRate: results.filter((result) => result.testPass).length / results.length,
    }
  }

  return {
    meanScore: mean(evaluations.map((result) => result.score)),
    passRate:
      trials.filter((trial) => trial.evaluations.length > 0 && trial.evaluations.every((result) => result.testPass))
        .length / trials.length,
    evaluators,
  }
}

function compareQuality<Output, Units extends MeasurementUnits, TargetName extends string>(
  pairs: TrialPair<Output, Units, TargetName>[],
): QualityComparison | undefined {
  const scoredPairs = pairs.flatMap(([baseline, candidate]) => {
    if (baseline.evaluations.length === 0 || candidate.evaluations.length === 0) return []
    return [
      {
        baselineScore: mean(baseline.evaluations.map((result) => result.score)),
        candidateScore: mean(candidate.evaluations.map((result) => result.score)),
        baselinePass: baseline.evaluations.every((result) => result.testPass),
        candidatePass: candidate.evaluations.every((result) => result.testPass),
      },
    ]
  })
  if (scoredPairs.length === 0) return undefined

  const evaluatorNames = [
    ...new Set(
      pairs.flatMap(([baseline, candidate]) => [
        ...baseline.evaluations.map((result) => result.evaluator),
        ...candidate.evaluations.map((result) => result.evaluator),
      ]),
    ),
  ]
  const evaluators: Record<string, EvaluationComparison> = {}
  for (const evaluator of evaluatorNames) {
    const evaluatorPairs = pairs.flatMap(([baseline, candidate]) => {
      const baselineResult = baseline.evaluations.find((result) => result.evaluator === evaluator)
      const candidateResult = candidate.evaluations.find((result) => result.evaluator === evaluator)
      return baselineResult === undefined || candidateResult === undefined
        ? []
        : [[baselineResult, candidateResult] as const]
    })
    if (evaluatorPairs.length === 0) continue
    evaluators[evaluator] = {
      meanScoreDelta: mean(evaluatorPairs.map(([baseline, candidate]) => candidate.score - baseline.score)),
      passRateDelta:
        mean(evaluatorPairs.map(([, candidate]) => Number(candidate.testPass))) -
        mean(evaluatorPairs.map(([baseline]) => Number(baseline.testPass))),
      outcomes: summarizeOutcomes(
        evaluatorPairs.map(([baseline, candidate]) => [baseline.score, candidate.score] as const),
      ),
    }
  }

  return {
    meanScoreDelta: mean(scoredPairs.map((pair) => pair.candidateScore - pair.baselineScore)),
    passRateDelta:
      mean(scoredPairs.map((pair) => Number(pair.candidatePass))) -
      mean(scoredPairs.map((pair) => Number(pair.baselinePass))),
    outcomes: summarizeOutcomes(scoredPairs.map((pair) => [pair.baselineScore, pair.candidateScore] as const)),
    evaluators,
  }
}

function summarizeOutcomes(pairs: readonly (readonly [number, number])[]): PairwiseOutcomes {
  const outcomes: PairwiseOutcomes = { wins: 0, ties: 0, losses: 0 }
  for (const [baseline, candidate] of pairs) {
    if (Math.abs(candidate - baseline) <= Number.EPSILON) outcomes.ties += 1
    else if (candidate > baseline) outcomes.wins += 1
    else outcomes.losses += 1
  }
  return outcomes
}

function pairTrials<Output, Units extends MeasurementUnits, TargetName extends string>(
  baseline: BenchmarkTrial<Output, Units, TargetName>[],
  candidate: BenchmarkTrial<Output, Units, TargetName>[],
): TrialPair<Output, Units, TargetName>[] {
  const baselineByKey = new Map(baseline.map((trial) => [trialKey(trial), trial]))
  return candidate.flatMap((trial) => {
    const baselineTrial = baselineByKey.get(trialKey(trial))
    return baselineTrial === undefined ? [] : [[baselineTrial, trial]]
  })
}

function trialKey(trial: { caseName: string; iteration: number }): string {
  return `${trial.caseName}\u0000${trial.iteration}`
}

function completedMeasurements<Output, Units extends MeasurementUnits, TargetName extends string>(
  trials: BenchmarkTrial<Output, Units, TargetName>[],
  name: keyof Units,
): number[] {
  return trials.flatMap((trial) => {
    const value = measurementValue(trial, name)
    return value === undefined ? [] : [value]
  })
}

function measurementValue<Output, Units extends MeasurementUnits, TargetName extends string>(
  trial: BenchmarkTrial<Output, Units, TargetName>,
  name: keyof Units,
): number | undefined {
  if (trial.status !== 'completed') return undefined
  return trial.result.measurements?.[name]
}

function summarizeDistribution(values: number[]): DistributionSummary {
  if (values.length === 0) throw new Error('Cannot summarize an empty distribution.')
  const sorted = [...values].sort((left, right) => left - right)
  return {
    count: sorted.length,
    min: sorted[0]!,
    mean: mean(sorted),
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    max: sorted.at(-1)!,
  }
}

function quantile(sorted: number[], probability: number): number {
  if (sorted.length === 1) return sorted[0]!
  const position = (sorted.length - 1) * probability
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const fraction = position - lower
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * fraction
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function formatSigned(value: number): string {
  const formatted = formatNumber(Math.abs(value))
  if (value > 0) return `+${formatted}`
  if (value < 0) return `-${formatted}`
  return formatted
}

function serializeTrial(trial: BenchmarkTrial<unknown>): Record<string, unknown> {
  const base = {
    target: trial.target,
    case_name: trial.caseName,
    iteration: trial.iteration,
    session_id: trial.sessionId,
    status: trial.status,
    evaluations: trial.evaluations.map((evaluation) => ({
      evaluator: evaluation.evaluator,
      score: evaluation.score,
      test_pass: evaluation.testPass,
      reason: evaluation.reason,
      outputs: evaluation.outputs.map(evaluationOutputToJSON),
    })),
  }
  if (trial.status === 'failed') return { ...base, error: trial.error }
  return {
    ...base,
    result: {
      output: trial.result.output,
      trajectory: trial.result.trajectory ?? null,
      interactions: serializeInteractions(trial.result.interactions),
      environment_state: trial.result.environmentState ?? null,
      measurements: trial.result.measurements ?? {},
    },
  }
}

function deserializeTrial<Output>(value: Record<string, any>): BenchmarkTrial<Output, MeasurementUnits, string> {
  const evaluations: BenchmarkEvaluationResult[] = (value.evaluations ?? []).map((evaluation: Record<string, any>) => ({
    evaluator: String(evaluation.evaluator),
    score: Number(evaluation.score),
    testPass: Boolean(evaluation.testPass ?? evaluation.test_pass),
    reason: String(evaluation.reason ?? ''),
    outputs: ((evaluation.outputs ?? []) as (EvaluationOutput | SerializedEvaluationOutput)[]).map(
      evaluationOutputFromJSON,
    ),
  }))
  const base = {
    target: String(value.target),
    caseName: String(value.caseName ?? value.case_name),
    iteration: Number(value.iteration),
    sessionId: String(value.sessionId ?? value.session_id),
    evaluations,
  }
  if (value.status === 'failed') {
    return { ...base, status: 'failed', error: String(value.error) }
  }
  const result = (value.result ?? {}) as Record<string, any>
  const environmentState = result.environmentState ?? result.environment_state
  return {
    ...base,
    status: 'completed',
    result: {
      output: result.output as Output,
      ...(result.trajectory !== undefined && result.trajectory !== null && { trajectory: result.trajectory }),
      ...(result.interactions !== undefined &&
        result.interactions !== null && { interactions: deserializeInteractions(result.interactions) }),
      ...(environmentState !== undefined &&
        environmentState !== null && { environmentState: environmentState as EnvironmentState[] }),
      measurements: (result.measurements ?? {}) as Record<string, number>,
    },
  }
}

function serializeInteractions(interactions: Interaction[] | undefined): Record<string, unknown>[] | null {
  if (interactions === undefined) return null
  return interactions.map((interaction) => ({
    ...(interaction.nodeName !== undefined && { node_name: interaction.nodeName }),
    ...(interaction.dependencies !== undefined && { dependencies: interaction.dependencies }),
    ...(interaction.messages !== undefined && { messages: interaction.messages }),
  }))
}

function deserializeInteractions(interactions: Record<string, any>[]): Interaction[] {
  return interactions.map((interaction) => ({
    ...(interaction.nodeName !== undefined && { nodeName: interaction.nodeName as string }),
    ...(interaction.node_name !== undefined && { nodeName: interaction.node_name as string }),
    ...(interaction.dependencies !== undefined && { dependencies: interaction.dependencies as unknown[] }),
    ...(interaction.messages !== undefined && { messages: interaction.messages as unknown[] }),
  }))
}
