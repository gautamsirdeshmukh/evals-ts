import { randomUUID } from 'node:crypto'
import type { EnvironmentState, Interaction } from './types/evaluation.js'

export interface CaseOptions<Input, Output> {
  input: Input
  name?: string | null
  sessionId?: string
  expectedOutput?: Output | null
  expectedAssertion?: string | null
  expectedTrajectory?: unknown[] | null
  expectedInteractions?: Interaction[] | null
  expectedEnvironmentState?: EnvironmentState[] | null
  metadata?: Record<string, unknown> | null
}

/**
 * A single test case, representing a row in an Experiment.
 *
 * Each test case represents a single test scenario with inputs to test.
 * Optionally, a test case may contains a name, expected outputs, expected trajectory, expected interactions
 * and arbitrary metadata.
 *
 * @property input The input to the task. eg. the query to the agent
 * @property name The name of the test case. This will be used to identify the test in the summary report.
 * @property sessionId The session ID for the test case. Automatically generates a UUID4 if not provided.
 * @property expectedOutput The expected response given the input. eg. the agent's response
 * @property expectedAssertion Human-authored success assertions describing expected agent actions,
 *   responses, or behaviors. Used by assertion-based evaluators (e.g., GoalSuccessRateEvaluator)
 *   to judge whether the agent satisfied explicit criteria rather than inferring goals
 *   from the conversation.
 * @property expectedTrajectory The expected trajectory of a task given the input. eg. sequence of tools
 * @property expectedInteractions The expected interaction sequence given the input (ideal for multi-agent systems).
 * @property metadata Additional information about the test case.
 *
 * @example
 * const evaluationCase = new Case<string, string>({
 *   name: 'Simple Math',
 *   input: 'What is 2x2?',
 *   expectedOutput: '2x2 is 4.',
 *   expectedTrajectory: ['calculator'],
 *   metadata: { category: 'math' },
 * })
 */
export class Case<Input = unknown, Output = unknown> {
  name: string | null
  sessionId: string
  input: Input
  expectedOutput: Output | null
  expectedAssertion: string | null
  expectedTrajectory: unknown[] | null
  expectedInteractions: Interaction[] | null
  expectedEnvironmentState: EnvironmentState[] | null
  metadata: Record<string, unknown> | null

  constructor(options: CaseOptions<Input, Output>) {
    if (!options || !Object.prototype.hasOwnProperty.call(options, 'input')) {
      throw new TypeError('Case input is required')
    }
    this.name = options.name ?? null
    this.sessionId = options.sessionId ?? randomUUID()
    this.input = options.input
    this.expectedOutput = options.expectedOutput ?? null
    this.expectedAssertion = options.expectedAssertion ?? null
    this.expectedTrajectory = options.expectedTrajectory ?? null
    this.expectedInteractions = normalizeInteractions(options.expectedInteractions)
    this.expectedEnvironmentState = options.expectedEnvironmentState ?? null
    this.metadata = options.metadata ?? null
  }

  clone(): Case<Input, Output> {
    return Case.fromJSON(deepClone(this.toJSON())) as Case<Input, Output>
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      session_id: this.sessionId,
      input: this.input,
      expected_output: this.expectedOutput,
      expected_assertion: this.expectedAssertion,
      expected_trajectory: this.expectedTrajectory,
      expected_interactions:
        this.expectedInteractions === null
          ? null
          : this.expectedInteractions.map((item) => ({
              ...(item.nodeName !== undefined && { node_name: item.nodeName }),
              ...(item.dependencies !== undefined && { dependencies: item.dependencies }),
              ...(item.messages !== undefined && { messages: item.messages }),
            })),
      expected_environment_state: this.expectedEnvironmentState,
      metadata: this.metadata,
    }
  }

  static fromJSON<Input = unknown, Output = unknown>(value: Record<string, any>): Case<Input, Output> {
    return new Case({
      name: value.name ?? null,
      sessionId: value.sessionId ?? value.session_id,
      input: value.input as Input,
      expectedOutput: (value.expectedOutput ?? value.expected_output ?? null) as Output | null,
      expectedAssertion: value.expectedAssertion ?? value.expected_assertion ?? null,
      expectedTrajectory: value.expectedTrajectory ?? value.expected_trajectory ?? null,
      expectedInteractions: value.expectedInteractions ?? value.expected_interactions ?? null,
      expectedEnvironmentState: value.expectedEnvironmentState ?? value.expected_environment_state ?? null,
      metadata: value.metadata ?? null,
    })
  }
}

function normalizeInteractions(value: Interaction[] | null | undefined): Interaction[] | null {
  if (value == null) return null
  if (!Array.isArray(value)) throw new TypeError('expectedInteractions must be an array or null')
  return value.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new TypeError('each expected interaction must be an object')
    }
    const record = item as Interaction & Record<string, unknown>
    const normalized: Interaction = {}
    const nodeName = record.nodeName ?? record.node_name
    if (typeof nodeName === 'string') normalized.nodeName = nodeName
    if (Array.isArray(record.dependencies)) normalized.dependencies = record.dependencies
    if (Array.isArray(record.messages)) normalized.messages = record.messages
    return normalized
  })
}

function deepClone<T>(value: T, seen = new Map<object, unknown>()): T {
  if (typeof value !== 'object' || value === null) return value
  const existing = seen.get(value)
  if (existing !== undefined) return existing as T
  if (value instanceof Date) return new Date(value) as T
  if (value instanceof Uint8Array) return value.slice() as T
  if (Array.isArray(value)) {
    const result: unknown[] = []
    seen.set(value, result)
    result.push(...value.map((item) => deepClone(item, seen)))
    return result as T
  }
  const result: Record<PropertyKey, unknown> = {}
  seen.set(value, result)
  for (const key of Reflect.ownKeys(value)) {
    result[key] = deepClone((value as Record<PropertyKey, unknown>)[key], seen)
  }
  return result as T
}
