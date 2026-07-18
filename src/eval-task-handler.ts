import { Agent } from '@strands-agents/sdk'
import type { Case } from './case.js'
import { StrandsInMemorySessionMapper, type SessionMapper } from './mappers/index.js'
import { StrandsEvalsTelemetry } from './telemetry/index.js'
import type { TaskOutput } from './types/evaluation.js'

/**
 * Base handler that normalizes task function return values.
 *
 * Subclass to add behavior before/after task execution (e.g., telemetry collection).
 */
export class EvalTaskHandler {
  /** Called before the task function runs. Override to add setup logic. */
  before(_evaluationCase: Case): void | Promise<void> {}

  /**
   * Called after the task function runs. Normalizes the result to a dict.
   *
   * @param _evaluationCase The test case that was executed.
   * @param result The raw return value from the task function.
   * @returns A dict compatible with Experiment (must have at least "output" key).
   */
  after(_evaluationCase: Case, result: unknown): TaskOutput | Promise<TaskOutput> {
    if (typeof result === 'object' && result !== null) return result as TaskOutput
    return { output: String(result) }
  }
}

/**
 * Handler that collects OpenTelemetry spans and maps them to a Session.
 *
 * Use with `evalTask` when your evaluators need trajectory data.
 *
 * This handler shares a single span exporter across calls. Use only with
 * sequential execution (runEvaluations) or runEvaluationsAsync with
 * maxWorkers=1. For concurrent execution, each worker needs its own
 * TracedHandler instance.
 *
 * @example
 * const handler = new TracedHandler()
 * const myTask = evalTask(() => new Agent({ model: '...', tools: [calculator] }), handler)
 */
export class TracedHandler extends EvalTaskHandler {
  readonly telemetry: StrandsEvalsTelemetry
  readonly mapper: SessionMapper

  /**
   * @param options.mapper Session mapper to use. Defaults to StrandsInMemorySessionMapper.
   * @param options.telemetry Telemetry to use. Defaults to a StrandsEvalsTelemetry with an in-memory exporter.
   */
  constructor(
    options: {
      mapper?: SessionMapper
      telemetry?: StrandsEvalsTelemetry
    } = {},
  ) {
    super()
    this.telemetry = options.telemetry ?? new StrandsEvalsTelemetry().setupInMemoryExporter()
    this.mapper = options.mapper ?? new StrandsInMemorySessionMapper()
  }

  override before(_evaluationCase: Case): void {
    // Node's InMemorySpanExporter exposes `reset()`; Python's exposes `clear()`.
    this.telemetry.inMemoryExporter.reset()
  }

  override async after(evaluationCase: Case, result: unknown): Promise<TaskOutput> {
    const output = await super.after(evaluationCase, result)
    // Mirrors Python's `processed.setdefault("trajectory", session)`: only populate the
    // trajectory when the task did not already supply one. The span collection and mapping
    // are performed lazily (only when needed), which is a behavioural no-op for setdefault.
    if (output.trajectory === undefined) {
      await this.telemetry.forceFlush()
      output.trajectory = this.mapper.mapToSession(
        this.telemetry.inMemoryExporter.getFinishedSpans(),
        evaluationCase.sessionId,
      )
    }
    return output
  }
}

/**
 * Wraps a task function with evaluation behavior.
 *
 * The task function can:
 * - Take no arguments (simple) or a Case argument (for per-case customization). JavaScript
 *   ignores extra arguments, so a zero-arg function called with a Case behaves as in Python's
 *   `_accepts_case` check.
 * - Return an Agent (auto-invoked with case.input), a string, or a dict.
 *
 * @param task The task function to wrap.
 * @param handler Handler that runs before/after the task function.
 *   Defaults to EvalTaskHandler (normalizes return values only).
 * @returns A function that takes a Case and returns the normalized TaskOutput.
 *
 * @example
 * const myTask = evalTask(() => new Agent({ model: '...', tools: [calculator] }))
 *
 * const myTracedTask = evalTask((evaluationCase) => {
 *   const tools = evaluationCase.metadata?.useCalc ? [calculator] : []
 *   return new Agent({ model: '...', tools })
 * }, new TracedHandler())
 */
export function evalTask<Input, Output>(
  task: ((evaluationCase: Case<Input, Output>) => unknown | Promise<unknown>) | (() => unknown | Promise<unknown>),
  handler: EvalTaskHandler = new EvalTaskHandler(),
): (evaluationCase: Case<Input, Output>) => Promise<TaskOutput<Output, Input>> {
  return async (evaluationCase) => {
    await handler.before(evaluationCase)
    let result = await (task as (evaluationCase: Case<Input, Output>) => unknown)(evaluationCase)
    if (result instanceof Agent) {
      result = (await result.invoke(String(evaluationCase.input))).toString()
    }
    return (await handler.after(evaluationCase, result)) as TaskOutput<Output, Input>
  }
}
