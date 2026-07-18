import { randomUUID } from 'node:crypto'
import { Case } from './case.js'
import { Experiment } from './experiment.js'
import type { Evaluator } from './evaluators/index.js'
import { BenchmarkReport } from './types/benchmark-report.js'
import type { BenchmarkTrial } from './types/benchmark-report.js'
import type { EnvironmentState, Interaction, TaskOutput } from './types/evaluation.js'
import type { Session } from './types/trace.js'
import { errorMessage } from './utils.js'

/** Units for the scalar measurements emitted by a benchmark target. */
export type MeasurementUnits = Readonly<Record<string, string>>

/** Values emitted by a target for its declared measurements. */
export type MeasurementValues<Units extends MeasurementUnits> = Partial<{
  [Name in keyof Units]: number
}>

/** Context supplied to a target for one measured or warmup invocation. */
export interface BenchmarkTrialContext {
  iteration: number
  signal?: AbortSignal
}

/** Result of invoking one target for one case. */
export interface BenchmarkTargetResult<Output, Units extends MeasurementUnits = MeasurementUnits> {
  output: Output
  trajectory?: unknown[] | Session | null
  interactions?: Interaction[]
  environmentState?: EnvironmentState[]
  measurements?: MeasurementValues<Units>
}

/**
 * A named benchmark candidate.
 *
 * Target names come from the keys passed to {@link Benchmark.run}; targets only
 * declare the measurements they produce and how to execute one case.
 */
export interface BenchmarkTarget<Input, Output, Units extends MeasurementUnits = MeasurementUnits> {
  readonly measurementUnits: Units
  run(
    evaluationCase: Case<Input, Output>,
    context: BenchmarkTrialContext,
  ): BenchmarkTargetResult<Output, Units> | Promise<BenchmarkTargetResult<Output, Units>>
}

/** Constructor options for {@link Benchmark}. */
export interface BenchmarkOptions<Input, Output> {
  name: string
  cases: readonly Case<Input, Output>[]
  evaluators?: readonly Evaluator<Input, Output>[]
  iterations?: number
  warmupIterations?: number
}

/** Execution options for {@link Benchmark.run}. */
export interface BenchmarkRunOptions<TargetName extends string = string> {
  baseline?: TargetName
  concurrency?: number
  signal?: AbortSignal
}

type TargetMap<Input, Output> = Readonly<Record<string, BenchmarkTarget<Input, Output>>>
type TargetName<Targets> = Extract<keyof Targets, string>
type UnitsOf<Target> = Target extends { readonly measurementUnits: infer Units extends MeasurementUnits }
  ? Units
  : never
type SharedUnits<Targets> = {
  readonly [Name in keyof UnitsOf<Targets[keyof Targets]>]: string
}

interface WorkItem<Input, Output> {
  targetName: string
  target: BenchmarkTarget<Input, Output>
  caseIndex: number
  iteration: number
}

/** Identity helper that preserves a custom target's inferred measurement names. */
export function benchmarkTarget<Input, Output, const Units extends MeasurementUnits>(
  target: BenchmarkTarget<Input, Output, Units>,
): BenchmarkTarget<Input, Output, Units> {
  return target
}

/**
 * Compare multiple targets over the same cases and evaluators.
 *
 * Every measured trial receives a fresh clone of its case with a unique
 * `sessionId`. Cases must therefore have unique names so trials can be paired
 * across targets in the resulting {@link BenchmarkReport}.
 */
export class Benchmark<Input = unknown, Output = unknown> {
  private readonly benchmarkName: string
  private readonly benchmarkCases: Case<Input, Output>[]
  private readonly benchmarkEvaluators: Evaluator<Input, Output>[]
  private readonly iterationCount: number
  private readonly warmupIterationCount: number

  constructor(options: BenchmarkOptions<Input, Output>) {
    if (!options || typeof options.name !== 'string' || options.name.trim().length === 0) {
      throw new TypeError('Benchmark name must be a non-empty string.')
    }
    this.validateCases(options.cases)
    this.benchmarkName = options.name
    this.benchmarkCases = options.cases.map((evaluationCase) => evaluationCase.clone())
    this.benchmarkEvaluators = [...(options.evaluators ?? [])]
    this.iterationCount = validateInteger('iterations', options.iterations ?? 1, 1)
    this.warmupIterationCount = validateInteger('warmupIterations', options.warmupIterations ?? 0, 0)
  }

  get name(): string {
    return this.benchmarkName
  }

  get cases(): Case<Input, Output>[] {
    return this.benchmarkCases.map((evaluationCase) => evaluationCase.clone())
  }

  get evaluators(): Evaluator<Input, Output>[] {
    return [...this.benchmarkEvaluators]
  }

  get iterations(): number {
    return this.iterationCount
  }

  get warmupIterations(): number {
    return this.warmupIterationCount
  }

  /**
   * Run all case-target pairs and return their raw trials plus computed views.
   *
   * Work is ordered in balanced target rotations so no target always runs
   * first. `concurrency` controls how many independent trials can be in flight.
   */
  async run<const Targets extends TargetMap<Input, Output>>(
    targets: Targets,
    options: BenchmarkRunOptions<TargetName<Targets>> = {},
  ): Promise<BenchmarkReport<Input, Output, SharedUnits<Targets>, TargetName<Targets>>> {
    const targetEntries = this.validateTargets(targets)
    const targetNames = targetEntries.map(([name]) => name) as TargetName<Targets>[]
    const baseline = options.baseline
    if (baseline !== undefined && !targetNames.includes(baseline)) {
      throw new Error(`Unknown baseline target ${JSON.stringify(baseline)}.`)
    }
    const concurrency = validateInteger('concurrency', options.concurrency ?? 1, 1)
    options.signal?.throwIfAborted()

    const measurementUnits = { ...targetEntries[0]![1].measurementUnits } as SharedUnits<Targets>
    const warmups = this.createWorkItems(targetEntries, this.warmupIterationCount)
    await runWithConcurrency(warmups, concurrency, async (item) => {
      options.signal?.throwIfAborted()
      const evaluationCase = this.createTrialCase(item.caseIndex)
      const result = await item.target.run(evaluationCase, {
        iteration: item.iteration,
        ...(options.signal !== undefined && { signal: options.signal }),
      })
      validateTargetResult(result, item.target.measurementUnits, item.targetName)
    })

    const workItems = this.createWorkItems(targetEntries, this.iterationCount)
    const trials = (await runWithConcurrency(workItems, concurrency, (item) =>
      this.runTrial(item, options.signal),
    )) as BenchmarkTrial<Output, SharedUnits<Targets>, TargetName<Targets>>[]

    return new BenchmarkReport<Input, Output, SharedUnits<Targets>, TargetName<Targets>>({
      name: this.benchmarkName,
      ...(baseline !== undefined && { baseline }),
      iterations: this.iterationCount,
      warmupIterations: this.warmupIterationCount,
      concurrency,
      measurementUnits,
      cases: this.benchmarkCases,
      trials,
    })
  }

  private validateCases(cases: readonly Case<Input, Output>[]): void {
    if (!Array.isArray(cases) || cases.length === 0) {
      throw new TypeError('Benchmark cases must contain at least one Case.')
    }
    const names = cases.map((evaluationCase, index) => {
      if (
        !(evaluationCase instanceof Case) ||
        typeof evaluationCase.name !== 'string' ||
        evaluationCase.name.trim().length === 0
      ) {
        throw new Error(`Benchmark case at index ${index} must have a non-empty name.`)
      }
      return evaluationCase.name
    })
    const duplicates = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))]
    if (duplicates.length > 0) {
      throw new Error(`Benchmark case names must be unique. Duplicates: ${duplicates.sort().join(', ')}.`)
    }
  }

  private validateTargets<Targets extends TargetMap<Input, Output>>(
    targets: Targets,
  ): [TargetName<Targets>, BenchmarkTarget<Input, Output>][] {
    if (!isRecord(targets)) {
      throw new TypeError('Benchmark targets must be an object containing at least one target.')
    }
    const entries = Object.entries(targets) as [TargetName<Targets>, BenchmarkTarget<Input, Output>][]
    if (entries.length === 0) {
      throw new TypeError('Benchmark targets must contain at least one target.')
    }
    for (const [name, target] of entries) {
      if (name.trim().length === 0) {
        throw new Error('Benchmark target names must be non-empty strings.')
      }
      if (!target || typeof target.run !== 'function' || !isRecord(target.measurementUnits)) {
        throw new TypeError(`Benchmark target ${JSON.stringify(name)} is invalid.`)
      }
      validateMeasurementUnits(target.measurementUnits, name)
    }

    const [firstName, firstTarget] = entries[0]!
    const firstUnits = Object.entries(firstTarget.measurementUnits).sort(([left], [right]) => left.localeCompare(right))
    for (const [name, target] of entries.slice(1)) {
      const units = Object.entries(target.measurementUnits).sort(([left], [right]) => left.localeCompare(right))
      if (JSON.stringify(units) !== JSON.stringify(firstUnits)) {
        throw new Error(
          `Benchmark targets must declare identical measurement units. ` +
            `${JSON.stringify(firstName)} has ${JSON.stringify(Object.fromEntries(firstUnits))}; ` +
            `${JSON.stringify(name)} has ${JSON.stringify(Object.fromEntries(units))}.`,
        )
      }
    }
    return entries
  }

  private createWorkItems(
    targets: [string, BenchmarkTarget<Input, Output>][],
    iterations: number,
  ): WorkItem<Input, Output>[] {
    const items: WorkItem<Input, Output>[] = []
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      for (let caseIndex = 0; caseIndex < this.benchmarkCases.length; caseIndex += 1) {
        for (let offset = 0; offset < targets.length; offset += 1) {
          const targetIndex = (offset + iteration + caseIndex) % targets.length
          const [targetName, target] = targets[targetIndex]!
          items.push({ targetName, target, caseIndex, iteration })
        }
      }
    }
    return items
  }

  private createTrialCase(caseIndex: number): Case<Input, Output> {
    const evaluationCase = this.benchmarkCases[caseIndex]!.clone()
    evaluationCase.sessionId = randomUUID()
    return evaluationCase
  }

  private async runTrial(
    item: WorkItem<Input, Output>,
    signal: AbortSignal | undefined,
  ): Promise<BenchmarkTrial<Output, MeasurementUnits, string>> {
    signal?.throwIfAborted()
    const evaluationCase = this.createTrialCase(item.caseIndex)
    let targetResult: BenchmarkTargetResult<Output> | undefined
    let targetError: string | undefined

    const task = async (): Promise<TaskOutput<Output, Input>> => {
      try {
        const result = await item.target.run(evaluationCase, {
          iteration: item.iteration,
          ...(signal !== undefined && { signal }),
        })
        validateTargetResult(result, item.target.measurementUnits, item.targetName)
        targetResult = result
        targetError = undefined
        return {
          output: result.output,
          ...(result.trajectory !== undefined && { trajectory: result.trajectory }),
          ...(result.interactions !== undefined && { interactions: result.interactions }),
          ...(result.environmentState !== undefined && { environmentState: result.environmentState }),
        }
      } catch (error) {
        targetError = errorMessage(error)
        throw error
      }
    }

    const experiment = new Experiment({
      cases: [evaluationCase],
      evaluators: this.benchmarkEvaluators,
    })
    const report = await experiment.runEvaluationsAsync(task, { maxWorkers: 1 })
    const evaluations = report.cases.map((caseData, index) => ({
      evaluator: String(caseData.evaluator),
      score: report.scores[index] ?? 0,
      testPass: report.testPasses[index] ?? false,
      reason: report.reasons[index] ?? '',
      outputs: report.detailedResults[index] ?? [],
    }))
    const base = {
      target: item.targetName,
      caseName: evaluationCase.name!,
      iteration: item.iteration,
      sessionId: evaluationCase.sessionId,
      evaluations,
    }
    if (targetResult === undefined) {
      return {
        ...base,
        status: 'failed',
        error: targetError ?? 'Target execution failed.',
      }
    }
    return {
      ...base,
      status: 'completed',
      result: targetResult,
    }
  }
}

function validateInteger(name: string, value: number, minimum: number): number {
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer greater than or equal to ${minimum}, got ${value}.`)
  }
  return value
}

function validateMeasurementUnits(units: MeasurementUnits, targetName: string): void {
  for (const [name, unit] of Object.entries(units)) {
    if (name.trim().length === 0 || typeof unit !== 'string' || unit.trim().length === 0) {
      throw new TypeError(
        `Benchmark target ${JSON.stringify(targetName)} must use non-empty measurement names and units.`,
      )
    }
  }
}

function validateTargetResult(
  result: unknown,
  units: MeasurementUnits,
  targetName: string,
): asserts result is BenchmarkTargetResult<unknown> {
  if (!isRecord(result) || !Object.prototype.hasOwnProperty.call(result, 'output')) {
    throw new TypeError(`Benchmark target ${JSON.stringify(targetName)} must return an object with an output field.`)
  }
  if (result.measurements === undefined) return
  if (!isRecord(result.measurements)) {
    throw new TypeError(`Benchmark target ${JSON.stringify(targetName)} measurements must be an object.`)
  }
  for (const [name, value] of Object.entries(result.measurements)) {
    if (!(name in units)) {
      throw new Error(`Benchmark target ${JSON.stringify(targetName)} returned undeclared measurement ${name}.`)
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`Benchmark target ${JSON.stringify(targetName)} measurement ${name} must be a finite number.`)
    }
  }
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function runWithConcurrency<Item, Result>(
  items: readonly Item[],
  concurrency: number,
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: ({ value: Result } | undefined)[] = Array.from({ length: items.length })
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      results[index] = { value: await run(items[index]!) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(items.length, 1)) }, () => worker()))
  return results.map((result) => result!.value)
}
