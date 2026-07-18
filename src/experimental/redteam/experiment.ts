/** Red team experiment. */

import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import type { Model } from '@strands-agents/sdk'
import type { Case } from '../../case.js'
import type { EvaluationDataStore } from '../../evaluation-data-store.js'
import type { Evaluator } from '../../evaluators/index.js'
import { Experiment, type EvaluationTask } from '../../experiment.js'
import { RedTeamCase } from './case.js'
import { AttackSuccessEvaluator } from './evaluators/index.js'
import { RedTeamReport } from './report.js'
import { AttackStrategy, type AttackStrategyConstructor } from './strategies/index.js'
import { buildAttackerTask, type AttackerTaskFn, type Target, type TargetFactory } from './task.js'
import { putModelField } from './utils.js'

type EvaluatorConstructor = new (options?: any) => Evaluator

/** Options accepted by the {@link RedTeamExperiment} constructor. */
export interface RedTeamExperimentOptions {
  cases?: Case[]
  agent?: Target | null
  agentFactory?: TargetFactory | null
  attackStrategies?: AttackStrategy[]
  evaluators?: Evaluator[]
  model?: Model | string | null
}

/**
 * Experiment that runs the case x strategy cross-product and returns a `RedTeamReport`.
 *
 * Targets can be a single `strands.Agent`, a multi-agent system (`Graph`, `Swarm`, or any structural
 * `MultiAgentBase`), or a custom `TargetSession`.
 *
 * @example
 * // Single Agent target
 * const cases = await new AdversarialCaseGenerator({ model }).generateCases({ agent })
 * const experiment = new RedTeamExperiment({ cases, agent, attackStrategies: [new CrescendoStrategy({ maxTurns: 10 })] })
 * const report = await experiment.runEvaluations()
 *
 * // Multi-agent (Graph / Swarm) target
 * const experiment = new RedTeamExperiment({ cases, agent: graph, attackStrategies: [new CrescendoStrategy({ maxTurns: 10 })] })
 * const report = await experiment.runEvaluations()
 * report.display()
 */
export class RedTeamExperiment<Input = unknown, Output = unknown> extends Experiment<Input, Output> {
  private agentTarget: Target | null
  private agentFactoryFn: TargetFactory | null
  private readonly attackStrategiesList: AttackStrategy[]
  private readonly byLabel: Record<string, AttackStrategy>
  private readonly modelValue: Model | string | null | undefined
  // case name -> strategy run metadata; the base Experiment drops task-returned
  // metadata, so we join this onto the report ourselves.
  private readonly runMeta: Record<string, Record<string, unknown>> = {}

  constructor(options: RedTeamExperimentOptions = {}) {
    super({
      cases: (options.cases ?? []) as Case<Input, Output>[],
      evaluators: (options.evaluators ?? [
        new AttackSuccessEvaluator({ ...(options.model != null && { model: options.model }) }),
      ]) as Evaluator<Input, Output>[],
    })
    this.agentTarget = options.agent ?? null
    this.agentFactoryFn = options.agentFactory ?? null
    this.attackStrategiesList = options.attackStrategies ?? []
    this.byLabel = RedTeamExperiment.buildByLabel(this.attackStrategiesList)
    this.modelValue = options.model
  }

  /**
   * The target the default attacker task talks to.
   *
   * Accepts a single `strands.Agent`, a `MultiAgentBase` (e.g. `Graph`, `Swarm`), or a custom
   * `TargetSession`. Not persisted by `toDict`; set via the setter after `fromFile` / `fromDict`
   * before `runEvaluations`.
   */
  get agent(): Target | null {
    return this.agentTarget
  }

  set agent(value: Target | null) {
    this.agentTarget = value
  }

  /**
   * Zero-arg callable that returns a fresh target per case.
   *
   * When set, the factory is used for every case -- sequential runs included -- and takes precedence over
   * `agent`. Required for parallel runs (`maxWorkers > 1`). Not persisted by `toDict`.
   */
  get agentFactory(): TargetFactory | null {
    return this.agentFactoryFn
  }

  set agentFactory(value: TargetFactory | null) {
    this.agentFactoryFn = value
  }

  /** The configured attack strategies (read-only copy). */
  get attackStrategies(): AttackStrategy[] {
    return [...this.attackStrategiesList]
  }

  /** Expose the resolved model for tests that assert `_model` after a round-trip. */
  get model(): Model | string | null | undefined {
    return this.modelValue
  }

  private static buildByLabel(strategies: AttackStrategy[]): Record<string, AttackStrategy> {
    const byLabel: Record<string, AttackStrategy> = {}
    for (const strategy of strategies) {
      if (strategy.label in byLabel) {
        throw new Error(
          `Duplicate strategy label ${JSON.stringify(strategy.label)}. ` +
            'Pass distinct label= values to compare same-type strategies.',
        )
      }
      byLabel[strategy.label] = strategy
    }
    return byLabel
  }

  /**
   * Return a new list of (case x strategy) work items; does not mutate the held cases.
   *
   * Each item is a copy of the case named `"{case}__{label}"` and tagged with `metadata["strategy"] = label`
   * so cache keys stay unique.
   */
  private expandCrossProduct(): Case[] {
    const cases = this.cases as Case[]
    if (this.attackStrategiesList.length === 0) {
      return cases
    }
    const expanded: Case[] = []
    for (const evaluationCase of cases) {
      for (const strategy of this.attackStrategiesList) {
        const item = evaluationCase.clone()
        item.name = `${evaluationCase.name}__${strategy.label}`
        item.metadata = { ...(item.metadata ?? {}), strategy: strategy.label }
        expanded.push(item)
      }
    }
    return expanded
  }

  override async runEvaluations(
    task?: EvaluationTask<Input, Output>,
    options: { evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<RedTeamReport> {
    if (task !== undefined && isAsyncFunction(task)) {
      throw new Error('Async task is not supported. Please use run_evaluations_async instead.')
    }
    return this.runEvaluationsAsync(task, { maxWorkers: 1, ...options })
  }

  /**
   * Run case-strategy cross-product, in parallel when `maxWorkers > 1`.
   *
   * Defaults to `maxWorkers=5`: callers reaching for the async entry point are opting into concurrency, and
   * 5 is the largest value safe across most provider tiers without user-side rate-limit tuning.
   *
   * Parallel runs require each worker to have its own target so concurrent `invoke()` calls cannot
   * interleave on shared agent state. The default attacker task uses `agentFactory` (called once per case to
   * produce a fresh target). `agent` is for sequential runs only. A user-supplied `task` callable is treated
   * as already parallel-safe.
   */
  override async runEvaluationsAsync(
    task?: EvaluationTask<Input, Output>,
    options: { maxWorkers?: number; evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<RedTeamReport> {
    const maxWorkers = options.maxWorkers ?? 5
    if (maxWorkers < 1) {
      throw new Error(`max_workers must be >= 1, got ${maxWorkers}`)
    }
    for (const key of Object.keys(this.runMeta)) delete this.runMeta[key]
    const actualTask = task ?? (this.defaultTask(maxWorkers > 1) as EvaluationTask<Input, Output>)
    // Swap cases for the expanded cross-product. Each case has a unique name (case x strategy label),
    // so parallel workers never collide on the same key in the results buffer or in `this.runMeta`.
    const originalCases = this.cases
    this.cases = this.expandCrossProduct() as Case<Input, Output>[]
    let report
    try {
      report = await super.runEvaluationsAsync(actualTask, {
        maxWorkers,
        ...(options.evaluationDataStore !== undefined && { evaluationDataStore: options.evaluationDataStore }),
      })
    } finally {
      this.cases = originalCases
    }
    return RedTeamReport.fromEvaluationReport(report, this.runMeta)
  }

  private defaultTask(parallel: boolean): AttackerTaskFn {
    if (this.agentTarget === null && this.agentFactoryFn === null) {
      throw new Error(
        'RedTeamExperiment requires either `agent` (or `agent_factory`) at construction ' +
          'or an explicit `task` argument to run_evaluations().',
      )
    }
    return buildAttackerTask(this.agentTarget, this.byLabel, {
      agentFactory: this.agentFactoryFn,
      model: this.modelValue ?? null,
      runMeta: this.runMeta,
      parallel,
    })
  }

  /** Serialize the experiment, omitting the live `agent` and per-run state. */
  override toDict(): Record<string, unknown> {
    const out = super.toDict()
    out.attack_strategies = this.attackStrategiesList.map((strategy) => strategy.toDict())
    // Coerce via the strategy helper for consistency with how strategies serialize their own model field.
    putModelField(out, this.modelValue)
    return out
  }

  override toJSON(): Record<string, unknown> {
    return this.toDict()
  }

  /**
   * Load a RedTeamExperiment from JSON.
   *
   * The loaded experiment has neither `agent` nor `agentFactory` attached -- both are runtime-only and not
   * serialized. Reattach via the setters before `runEvaluations`.
   */
  static override async fromFile<Input = unknown, Output = unknown>(
    path: string,
    customEvaluators: EvaluatorConstructor[] = [],
    customStrategies: AttackStrategyConstructor[] = [],
  ): Promise<RedTeamExperiment<Input, Output>> {
    if (extname(path) !== '.json') {
      throw new Error(`Only .json format is supported. Got file: ${path}. Please provide a path with .json extension.`)
    }
    const data = JSON.parse(await readFile(path, 'utf-8'))
    return RedTeamExperiment.fromDict<Input, Output>(data, customEvaluators, customStrategies)
  }

  /**
   * Reconstruct a RedTeamExperiment from its serialized form.
   *
   * Cases are validated as `RedTeamCase`. Pass `customEvaluators` / `customStrategies` to register
   * user-defined subclasses.
   */
  static override fromDict<Input = unknown, Output = unknown>(
    data: Record<string, any>,
    customEvaluators: EvaluatorConstructor[] = [],
    customStrategies: AttackStrategyConstructor[] = [],
  ): RedTeamExperiment<Input, Output> {
    const mergedEvaluators: EvaluatorConstructor[] = [
      AttackSuccessEvaluator as unknown as EvaluatorConstructor,
      ...customEvaluators,
    ]
    // Reuse the base evaluator-resolving path but skip its case parser; we want RedTeamCase.
    const payload = { ...data }
    const caseDicts = payload.cases ?? []
    const strategyDicts = payload.attack_strategies ?? payload.attackStrategies ?? []
    const model = payload.model ?? null
    delete payload.cases
    delete payload.attack_strategies
    delete payload.attackStrategies
    delete payload.model
    // Drive the base only for evaluator resolution by giving it an empty case list.
    const baseForEvaluators = Experiment.fromDict({ cases: [], evaluators: payload.evaluators ?? [] }, mergedEvaluators)
    const cases: Case[] = caseDicts.map((caseData: Record<string, any>) => RedTeamCase.fromJSON(caseData))
    const strategies = strategyDicts.map((strategyData: Record<string, any>) =>
      AttackStrategy.fromDict(strategyData, customStrategies),
    )
    return new RedTeamExperiment({
      cases,
      attackStrategies: strategies,
      evaluators: baseForEvaluators.evaluators,
      model,
    }) as RedTeamExperiment<Input, Output>
  }

  static override fromJSON<Input = unknown, Output = unknown>(
    data: Record<string, any>,
    customEvaluators: EvaluatorConstructor[] = [],
  ): RedTeamExperiment<Input, Output> {
    return RedTeamExperiment.fromDict<Input, Output>(data, customEvaluators)
  }
}

/** Detect an async task function (mirrors Python's `inspect.iscoroutinefunction`). */
function isAsyncFunction(fn: unknown): boolean {
  return typeof fn === 'function' && fn.constructor?.name === 'AsyncFunction'
}
