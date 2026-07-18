/**
 * Shared helpers used by multiple detectors.
 *
 * Keeps internal plumbing (model resolution, context-overflow detection,
 * session/span serialization) in one place so failure detection, root
 * cause analysis, and future detectors can reuse it.
 */

import { BedrockModel, ContextWindowOverflowError, type Model } from '@strands-agents/sdk'
import { type Session, type Span, type Trace, spanToJSON } from '../types/trace.js'
import { DEFAULT_DETECTOR_MODEL } from './constants.js'

/**
 * Resolve a model parameter to a Model instance.
 *
 * @param model A Model instance (returned as-is), a model ID string
 *   (wrapped in BedrockModel), or null/undefined (uses default).
 */
export function resolveModel(model?: Model | string | null): Model {
  if (model === null || model === undefined) {
    return new BedrockModel({ modelId: DEFAULT_DETECTOR_MODEL })
  }
  if (typeof model === 'string') {
    return new BedrockModel({ modelId: model })
  }
  return model
}

/**
 * Check if the exception indicates a context window overflow.
 *
 * Strands Agent raises ContextWindowOverflowError for context overflows.
 * Also checks error message strings as a fallback for providers that raise
 * generic errors (e.g., ValidationException from Bedrock).
 */
export function isContextExceeded(exception: unknown): boolean {
  if (exception instanceof ContextWindowOverflowError) {
    return true
  }
  const message = String(exception).toLowerCase()
  return [
    'context window',
    'context length',
    'context_length',
    'too long',
    'max_tokens',
    'input_limit',
    'input too large',
  ].some((pattern) => message.includes(pattern))
}

/** Flatten all traces into a single span list. */
export function flattenTracesToSpans(traces: Trace[]): Span[] {
  return traces.flatMap((trace) => trace.spans)
}

/**
 * Serialize a full Session to JSON for the prompt.
 *
 * Uses a bare traces array rather than wrapping in a session object:
 * ``json.dumps([t.model_dump() for t in traces], indent=2)``.
 */
export function serializeSession(session: Session): string {
  return JSON.stringify(
    session.traces.map((trace) => ({
      trace_id: trace.traceId,
      session_id: trace.sessionId,
      spans: trace.spans.map(spanToJSON),
    })),
    null,
    2,
  )
}

/**
 * Group spans back into trace-like structures for prompt formatting.
 *
 * When spans from different traces end up in the same chunk (because
 * flattening loses trace boundaries), this reconstructs the per-trace
 * grouping so the LLM can distinguish which spans belong to which turn.
 */
export function groupSpansIntoTraces(spans: Span[]): Record<string, unknown>[] {
  // OrderedDict in Python preserves insertion order; a Map does the same here.
  const tracesMap = new Map<string, Span[]>()
  for (const span of spans) {
    const traceId = span.spanInfo.traceId ?? 'unknown'
    if (!tracesMap.has(traceId)) {
      tracesMap.set(traceId, [])
    }
    tracesMap.get(traceId)!.push(span)
  }

  const traces: Record<string, unknown>[] = []
  for (const [traceId, traceSpans] of tracesMap) {
    traces.push({
      trace_id: traceId,
      session_id: traceSpans[0]?.spanInfo.sessionId ?? '',
      spans: traceSpans.map(spanToJSON),
    })
  }
  return traces
}

/**
 * Serialize a list of spans as a bare traces array for chunk prompts.
 *
 * Uses the same bare traces array format as serializeSession, not
 * wrapped in a session object:
 * ``json.dumps(chunk_traces, indent=2)``.
 */
export function serializeSpans(spans: Span[]): string {
  return JSON.stringify(groupSpansIntoTraces(spans), null, 2)
}
