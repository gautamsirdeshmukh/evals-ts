/**
 * Tracing module for strands_evals.
 *
 * This module provides OpenTelemetry-based tracing capabilities for evaluation workflows,
 * allowing detailed observability into evaluators, evaluation data, and agent execution.
 */

export { StrandsEvalsTelemetry, getOtelResource } from './config.js'
export { getTracer, serialize } from './tracer.js'

// The CloudWatch logger has no Python counterpart under strands_evals.telemetry; it is a
// TypeScript-only helper used by the AgentCore online-evaluation path and re-exported here.
export * from './cloudwatch-logger.js'
