/**
 * Chaos Experiment.
 *
 * Composes the base Experiment to run ChaosCase objects through evaluators,
 * providing deterministic evaluation of agent resilience under tool failures.
 */

import { Experiment, type EvaluationTask, type ExperimentOptions } from '../experiment.js'
import type { EvaluationDataStore } from '../evaluation-data-store.js'
import type { Evaluator } from '../evaluators/index.js'
import type { EvaluationReport } from '../types/evaluation-report.js'
import type { ChaosCase } from './case.js'
import { withChaosCase } from './context.js'

/**
 * Runs ChaosCase objects through evaluators with chaos-aware dispatch.
 *
 * Sets the active ChaosCase in the context handle before each task invocation
 * so the ChaosPlugin can read the case's effects at hook time. The user's task
 * body contains zero chaos concepts — the plugin reads the active case from the
 * context.
 *
 * Use ``ChaosCase.expand()`` to generate the Cartesian product of base cases
 * × effect sets before passing them to this experiment.
 *
 * @example
 * import { Case } from '../case.js'
 * import { ChaosCase } from './case.js'
 * import { ChaosExperiment } from './experiment.js'
 * import { ChaosPlugin } from './plugin.js'
 * import { Timeout, NetworkError } from './effects.js'
 *
 * const chaos = new ChaosPlugin()
 *
 * const cases = [new Case({ input: 'Find flights to Tokyo', name: 'flight_search' })]
 * const effectMaps = {
 *   search_timeout: { toolEffects: { search_tool: [new Timeout()] } },
 *   db_network_error: { toolEffects: { database_tool: [new NetworkError()] } },
 * }
 * const chaosCases = ChaosCase.expand(cases, effectMaps)
 *
 * const myTask = (evaluationCase) => {
 *   const agent = new Agent({ tools: [searchTool, databaseTool], plugins: [chaos] })
 *   return { output: String(agent(evaluationCase.input)) }
 * }
 *
 * const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [myEvaluator] })
 * const report = await experiment.runEvaluations(myTask)
 */
export class ChaosExperiment<Input = unknown, Output = unknown> {
  private readonly _cases: ChaosCase<Input, Output>[]
  private readonly experiment: Experiment<Input, Output>

  /**
   * Initialize a ChaosExperiment.
   *
   * @param options.cases ChaosCase objects to evaluate. Use ``ChaosCase.expand()``
   *   to generate these from base cases and effect sets.
   * @param options.evaluators Evaluators to assess results.
   */
  constructor(options: { cases: ChaosCase<Input, Output>[]; evaluators?: Evaluator<Input, Output>[] }) {
    this._cases = options.cases
    // Internal Experiment with the chaos cases
    const experimentOptions: ExperimentOptions<Input, Output> = { cases: [...options.cases] }
    if (options.evaluators) experimentOptions.evaluators = options.evaluators
    this.experiment = new Experiment(experimentOptions)
  }

  /** The ChaosCase objects configured for this experiment. */
  get cases(): ChaosCase<Input, Output>[] {
    return this._cases
  }

  /**
   * Run evaluations across all ChaosCase objects.
   *
   * Delegates to runEvaluationsAsync with maxWorkers=1, mirroring the base
   * Experiment pattern.
   *
   * @param task The task function to evaluate. Takes a ChaosCase and returns output.
   *   The task body should contain zero chaos concepts — just construct the agent
   *   with plugins=[chaos] and call it.
   * @throws Error If an async task is passed (use runEvaluationsAsync instead).
   */
  runEvaluations(
    task: EvaluationTask<Input, Output>,
    options: { evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<EvaluationReport> {
    // Check the original task (before wrapping): the wrapper is a plain arrow, so
    // the base Experiment's async-function guard cannot see through it.
    if (isAsyncFunction(task)) {
      return Promise.reject(
        new Error('Async task is not supported in run_evaluations. Please use run_evaluations_async instead.'),
      )
    }
    return this.experiment.runEvaluations(this.wrapTask(task), options)
  }

  /**
   * Run evaluations asynchronously across all ChaosCase objects.
   *
   * Wraps the user's task to set the active case before each case execution.
   * The base Experiment handles sync-to-async dispatch internally.
   *
   * @param task The task function (sync or async).
   * @param options.maxWorkers Maximum number of parallel workers.
   */
  runEvaluationsAsync(
    task: EvaluationTask<Input, Output>,
    options: { maxWorkers?: number; evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<EvaluationReport> {
    return this.experiment.runEvaluationsAsync(this.wrapTask(task), options)
  }

  /**
   * Wrap a task function to activate the correct ChaosCase in the context.
   *
   * Sets/resets the active case around each invocation so the plugin reads the
   * correct effects at hook time, and so concurrent workers stay isolated.
   */
  private wrapTask(task: EvaluationTask<Input, Output>): EvaluationTask<Input, Output> {
    return (evaluationCase) => withChaosCase(evaluationCase as ChaosCase<Input, Output>, () => task(evaluationCase))
  }
}

function isAsyncFunction(fn: unknown): boolean {
  return typeof fn === 'function' && fn.constructor?.name === 'AsyncFunction'
}
