/**
 * Detectors for analyzing agent execution traces.
 *
 * Detectors answer "why did my agent behave this way?" by analyzing Session
 * traces for failures, summarizing execution, extracting user requests, and
 * performing root cause analysis.
 */

// Types (re-exported for the public detectors namespace).
export {
  ConfidenceLevel,
  DiagnosisConfig,
  DiagnosisResult,
  DiagnosisTrigger,
  FailureDetectionStructuredOutputSchema,
  FailureErrorSchema,
  FailureItem,
  FailureOutput,
  FixRecommendationSchema,
  RCAItem,
  RCAOutput,
  RCAStructuredOutputSchema,
  RootCauseItemSchema,
  type DiagnosisConfigOptions,
  type FailureDetectionStructuredOutput,
  type FailureError,
  type FixRecommendation,
  type RCAStructuredOutput,
  type RootCauseItem,
} from '../types/detector.js'

// Constants.
export * from './constants.js'

// Chunking utilities.
export * from './chunking.js'

// Shared helpers.
export * from './utils.js'

// Core detectors.
export { detectFailures, type DetectFailuresOptions } from './failure-detector.js'
export {
  analyzeRootCause,
  pruneSessionToFailurePaths,
  parseStructuredResult,
  traceToRoots,
  collectDescendants,
  type AnalyzeRootCauseOptions,
} from './root-cause-analyzer.js'

// Diagnosis.
export { diagnoseSession, type DiagnoseSessionOptions } from './diagnosis.js'

// Additional failure-detector helpers.
export {
  extractJson,
  parseTextResult,
  callModel,
  getPromptOverheadTokens,
  resolveConfidenceThreshold,
} from './failure-detector.js'

// Prompt template namespaces.
export * as promptTemplates from './prompt-templates/index.js'
