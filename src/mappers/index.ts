/** Converters for transforming telemetry data to Session format. */

export { CloudWatchLogsParser, parseCloudWatchLogs, DEFAULT_SESSION_ID } from './cloudwatch-parser.js'
export { CloudWatchSessionMapper } from './cloudwatch-session-mapper.js'
export { LangChainOtelSessionMapper } from './langchain-otel-session-mapper.js'
export { OpenInferenceSessionMapper } from './openinference-session-mapper.js'
export {
  OpenSearchSessionMapper,
  parseTime,
  type OpenSearchMessage,
  type OpenSearchSpanRecord,
} from './opensearch-session-mapper.js'
export { normalizeToFlatSpans, type NormalizedSpan, type SessionMapper } from './session-mapper.js'
export {
  GenAIConventionVersion,
  StrandsInMemorySessionMapper,
  type ReadableSpanLike,
} from './strands-in-memory-session-mapper.js'
export {
  detectOtelMapper,
  getBody,
  getScopeName,
  joinToolResultContent,
  pythonStr,
  readableSpansToDicts,
} from './utils.js'
