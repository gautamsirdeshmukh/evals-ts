/** TraceProvider interface for retrieving agent trace data from observability backends. */

import type { Case } from '../case.js'
import type { TaskOutput } from '../types/evaluation.js'

/**
 * Retrieves agent trace data from observability backends for evaluation.
 *
 * Implementations handle authentication, pagination, and conversion from
 * provider-native formats to the types the evals system consumes.
 */
export abstract class TraceProvider {
  /**
   * Retrieve all data needed to evaluate a session.
   *
   * This is the primary access pattern — given a session ID, fetch all
   * traces, extract the agent output and trajectory, and return them
   * in a format ready for evaluation.
   *
   * Note: Python's `get_evaluation_data` is synchronous; in TypeScript it is
   * async because provider I/O (AWS, HTTP) has no synchronous equivalent in Node.
   *
   * @param sessionId - The session identifier (maps to Strands session_id)
   * @returns TaskOutput with 'output' (final agent response) and
   *   'trajectory' (Session containing all traces/spans)
   * @throws SessionNotFoundError If no traces found for sessionId
   * @throws ProviderError If the provider is unreachable or returns an error
   */
  abstract getEvaluationData(sessionId: string): Promise<TaskOutput>

  /**
   * Return a task callable that fetches evaluation data by session_id.
   *
   * @returns A callable that takes a single Case and returns the TaskOutput
   *   for that case's session.
   */
  asTask(): (evaluationCase: Case) => Promise<TaskOutput> {
    return (evaluationCase) => this.getEvaluationData(evaluationCase.sessionId)
  }
}
