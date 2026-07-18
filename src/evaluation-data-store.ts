import type { EvaluationData } from './types/evaluation.js'

/**
 * Protocol for loading and saving evaluation data.
 *
 * Implementations can use any storage backend (local files, S3, databases, etc.)
 * as long as they implement the load and save methods.
 */
export interface EvaluationDataStore {
  /**
   * Load cached evaluation data by case name.
   *
   * @param caseName The name of the case to load results for.
   * @returns The cached EvaluationData if found, None otherwise.
   */
  load(caseName: string): EvaluationData | null | Promise<EvaluationData | null>

  /**
   * Save evaluation data for a case.
   *
   * @param caseName The name of the case to save results for.
   * @param result The EvaluationData to save.
   */
  save(caseName: string, result: EvaluationData): void | Promise<void>
}

// Re-exported so existing imports of `LocalFileTaskResultStore` from this module keep resolving
// after the store was split into its own faithful file (mirroring Python's
// local_file_task_result_store.py). See ./local-file-task-result-store.ts.
export { LocalFileTaskResultStore } from './local-file-task-result-store.js'

/**
 * Serialize an EvaluationData record to its snake_case JSON wire form.
 *
 * TypeScript-only helper standing in for Pydantic's `model_dump_json`: the Python
 * `EvaluationData` is a `BaseModel`, whereas the TS port keeps it as a plain interface,
 * so serialization is centralized here. Emits snake_case keys to preserve on-disk/report
 * compatibility with the Python implementation.
 */
export function evaluationDataToJSON(data: EvaluationData): Record<string, unknown> {
  return {
    name: data.name ?? null,
    input: data.input,
    actual_output: data.actualOutput ?? null,
    expected_output: data.expectedOutput ?? null,
    expected_assertion: data.expectedAssertion ?? null,
    actual_trajectory: data.actualTrajectory ?? null,
    expected_trajectory: data.expectedTrajectory ?? null,
    metadata: data.metadata ?? null,
    actual_interactions:
      data.actualInteractions == null
        ? null
        : data.actualInteractions.map((item) => ({
            ...(item.nodeName !== undefined && { node_name: item.nodeName }),
            ...(item.dependencies !== undefined && { dependencies: item.dependencies }),
            ...(item.messages !== undefined && { messages: item.messages }),
          })),
    expected_interactions:
      data.expectedInteractions == null
        ? null
        : data.expectedInteractions.map((item) => ({
            ...(item.nodeName !== undefined && { node_name: item.nodeName }),
            ...(item.dependencies !== undefined && { dependencies: item.dependencies }),
            ...(item.messages !== undefined && { messages: item.messages }),
          })),
    actual_environment_state: data.actualEnvironmentState ?? null,
    expected_environment_state: data.expectedEnvironmentState ?? null,
  }
}

/**
 * Deserialize an EvaluationData record from its JSON wire form.
 *
 * TypeScript-only helper standing in for Pydantic's `model_validate_json`. Accepts the
 * snake_case keys emitted by {@link evaluationDataToJSON} (and tolerates camelCase).
 */
export function evaluationDataFromJSON(value: Record<string, any>): EvaluationData {
  const mapInteractions = (items: Record<string, any>[] | null | undefined) =>
    items?.map((item) => ({
      nodeName: item.nodeName ?? item.node_name,
      dependencies: item.dependencies,
      messages: item.messages,
    })) ?? null
  return {
    name: value.name ?? null,
    input: value.input,
    actualOutput: value.actualOutput ?? value.actual_output ?? null,
    expectedOutput: value.expectedOutput ?? value.expected_output ?? null,
    expectedAssertion: value.expectedAssertion ?? value.expected_assertion ?? null,
    actualTrajectory: value.actualTrajectory ?? value.actual_trajectory ?? null,
    expectedTrajectory: value.expectedTrajectory ?? value.expected_trajectory ?? null,
    metadata: value.metadata ?? null,
    actualInteractions: mapInteractions(value.actualInteractions ?? value.actual_interactions),
    expectedInteractions: mapInteractions(value.expectedInteractions ?? value.expected_interactions),
    actualEnvironmentState: value.actualEnvironmentState ?? value.actual_environment_state ?? null,
    expectedEnvironmentState: value.expectedEnvironmentState ?? value.expected_environment_state ?? null,
  }
}
