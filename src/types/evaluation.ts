import type { Session } from './trace.js'

/**
 * Represents a single interaction in a multi-agent or multi-step system.
 *
 * Used to capture the communication flow and dependencies between different
 * components (agents, tools, or processing nodes) during task execution.
 * All fields are optional to accommodate different interaction patterns.
 *
 * @property nodeName Identifier for the agent, tool, or component involved in this interaction
 * @property dependencies List of other nodes/components this interaction depends on or references
 * @property messages Sequence of messages, responses, or communication exchanged during this interaction
 *
 * @example
 * const interaction = {
 *   nodeName: 'calculator_agent',
 *   dependencies: ['input_parser', 'math_validator'],
 *   messages: ['Calculate 2+2'],
 * }
 */
export type Interaction = {
  nodeName?: string
  dependencies?: unknown[]
  messages?: unknown[]
}

/**
 * A named piece of environment state captured after task execution.
 *
 * @property name Identifier for this state (e.g., "test_results", "file_system")
 * @property state The captured state data
 */
export interface EnvironmentState {
  name: string
  state: unknown
}

/**
 * Structured output format for task functions that return complex results.
 *
 * Used when task functions need to return more than just the output response,
 * such as trajectory or interaction history. All fields are optional
 * to support different task complexity levels.
 *
 * @property output The primary response or result from the task
 * @property trajectory Sequence of steps, tools, or actions taken during task execution
 * @property interactions Communication flow between agents or components during execution
 * @property input A new input to replace the original in the evaluation, will not mutate the original test case
 */
export interface TaskOutput<Output = unknown, Input = unknown> {
  output?: Output
  trajectory?: unknown[] | Session | null
  interactions?: Interaction[]
  input?: Input
  environmentState?: EnvironmentState[]
}

/**
 * A record of all of the context for the evaluator to evaluate a test case.
 *
 * @property input The input to the task. eg. the query to the agent
 * @property actualOutput The actual response given the input.
 * @property expectedOutput The expected response given the input.
 * @property expectedAssertion Human-authored success assertions describing expected agent actions,
 *   responses, or behaviors. Used by assertion-based evaluators (e.g., GoalSuccessRateEvaluator)
 *   to judge whether the agent satisfied explicit criteria rather than inferring goals
 *   from the conversation.
 * @property actualTrajectory The actual trajectory of a task given the input.
 * @property expectedTrajectory The expected trajectory of a task given the input.
 * @property name The name of the test case. This will be used to identify the test in the summary report.
 * @property metadata Additional information about the test case.
 * @property actualInteractions The actual interaction sequence given the input.
 * @property expectedInteractions The expected interaction sequence given the input.
 */
export interface EvaluationData<Input = unknown, Output = unknown> {
  input: Input
  actualOutput?: Output | null
  name?: string | null
  expectedOutput?: Output | null
  expectedAssertion?: string | null
  expectedTrajectory?: unknown[] | Session | null
  actualTrajectory?: unknown[] | Session | null
  metadata?: Record<string, unknown> | null
  actualInteractions?: Interaction[] | null
  expectedInteractions?: Interaction[] | null
  actualEnvironmentState?: EnvironmentState[] | null
  expectedEnvironmentState?: EnvironmentState[] | null
}

/**
 * Structured output for LLM-based judge.
 *
 * @property score The score of the test case.
 * @property testPass Whether the test pass or fail.
 * @property reason The reason for the score for each test case.
 * @property label The categorical label corresponding to the score.
 */
export interface EvaluationOutput {
  score: number
  testPass: boolean
  reason?: string | null | undefined
  label?: string | null | undefined
}

export type SerializedEvaluationOutput = {
  score: number
  test_pass: boolean
  reason?: string | null
  label?: string | null
}

export function evaluationOutputFromJSON(value: EvaluationOutput | SerializedEvaluationOutput): EvaluationOutput {
  if ('testPass' in value) return { ...value }
  return {
    score: value.score,
    testPass: value.test_pass,
    ...(value.reason !== undefined && { reason: value.reason }),
    ...(value.label !== undefined && { label: value.label }),
  }
}

export function evaluationOutputToJSON(value: EvaluationOutput): SerializedEvaluationOutput {
  return {
    score: value.score,
    test_pass: value.testPass,
    ...(value.reason !== undefined && { reason: value.reason }),
    ...(value.label !== undefined && { label: value.label }),
  }
}
