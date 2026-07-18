/**
 * Utility functions for mapper selection and detection.
 */

import { SCOPE_LANGCHAIN_OTEL, SCOPE_OPENINFERENCE, SCOPE_STRANDS } from './constants.js'
import type { NormalizedSpan, SessionMapper } from './session-mapper.js'
// These mapper classes are only referenced at call time inside detectOtelMapper,
// mirroring the Python `detect_otel_mapper` lazy-import. ESM live bindings make
// the circular import (mappers import getBody/joinToolResultContent from here) safe.
import { CloudWatchSessionMapper } from './cloudwatch-session-mapper.js'
import { LangChainOtelSessionMapper } from './langchain-otel-session-mapper.js'
import { OpenInferenceSessionMapper } from './openinference-session-mapper.js'
import { StrandsInMemorySessionMapper } from './strands-in-memory-session-mapper.js'

/**
 * Coerce a value to a string the way Python's `str()` would.
 *
 * Node's `String()` differs from Python for a few primitives that the mapper
 * relies on (`str(False) == "False"`, `str(None) == "None"`) and for dicts
 * (`str({"text": "hi"}) == "{'text': 'hi'}"`). This helper reproduces those
 * conventions so tool-result coercion matches the Python source exactly.
 */
export function pythonStr(value: unknown): string {
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  return pythonRepr(value)
}

function pythonRepr(value: unknown): string {
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'string') return `'${value}'`
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => pythonRepr(item)).join(', ')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, val]) => `${pythonRepr(key)}: ${pythonRepr(val)}`,
    )
    return `{${entries.join(', ')}}`
  }
  return String(value)
}

/**
 * Serialize a value to JSON with recursively sorted object keys.
 *
 * Mirrors Python's `json.dumps(value, sort_keys=True)`. Note: Python inserts a
 * space after `:` and `,` separators by default, whereas Node's `JSON.stringify`
 * produces a compact string. This module keeps the compact form (matching the
 * rest of the evals-ts trace tests); the block-serialization behaviour — sorted
 * keys, JSON semantics — is identical.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)),
    )
  })
}

/**
 * Join all blocks in a Bedrock-style toolResult content list into one string.
 *
 * Bedrock toolResult.content is a list of typed blocks that are joined with a
 * newline separator so multi-paragraph tool outputs stay readable for downstream
 * LLM judges. text blocks pass through as-is, json blocks are serialized via
 * JSON, and image/document/video blocks become placeholder markers.
 *
 * @param content - A Bedrock-style toolResult content value. May be a list of typed
 *   block dicts, a non-list value (coerced to str), or None/empty.
 * @returns A single string with all block values newline-joined, or empty string for
 *   empty/None input. Note: empty-string text block values are excluded from
 *   the join (they contribute no visible content), so a list containing only
 *   empty-text blocks returns an empty string.
 */
export function joinToolResultContent(content: unknown): string {
  if (content === null || content === undefined) return ''
  if (Array.isArray(content) && content.length === 0) return ''
  if (!Array.isArray(content)) return pythonStr(content)

  const parts: string[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) {
      parts.push(pythonStr(block))
      continue
    }
    const value = block as Record<string, unknown>
    if ('text' in value) {
      parts.push(value.text === null || value.text === undefined ? '' : pythonStr(value.text))
    } else if ('json' in value) {
      parts.push(stableStringify(value.json))
    } else if ('image' in value) {
      parts.push('[image]')
    } else if ('document' in value) {
      parts.push('[document]')
    } else if ('video' in value) {
      parts.push('[video]')
    }
    // else: unknown block type, skipping
  }
  return parts.filter((part) => part).join('\n')
}

/**
 * Detect the appropriate mapper based on span scope and data format.
 *
 * Examines spans to determine:
 * 1. Which framework produced the traces (via scope.name)
 * 2. What data format is used (CloudWatch body vs gen_ai.* attributes)
 *
 * For Strands telemetry, auto-detects format:
 * - CloudWatch format: span_events[].body.input/output OR body directly
 * - InMemory format: gen_ai.* attributes
 *
 * @param spans - List of span dictionaries (normalized or raw)
 * @returns Appropriate SessionMapper instance
 *
 * @example
 * // After CloudWatchLogsParser normalization
 * const normalized = new CloudWatchLogsParser(rawLogs).parse()
 * const mapper = detectOtelMapper(normalized)
 * const session = mapper.mapToSession(normalized, 'session-123')
 */
export function detectOtelMapper(spans: any[]): SessionMapper {
  if (!spans || spans.length === 0) {
    return new StrandsInMemorySessionMapper()
  }

  // Detect scope and format from first relevant span
  for (const span of spans) {
    const scopeName = getScopeName(span)

    if (scopeName === SCOPE_LANGCHAIN_OTEL) {
      return new LangChainOtelSessionMapper()
    }

    if (scopeName === SCOPE_OPENINFERENCE) {
      return new OpenInferenceSessionMapper()
    }

    if (scopeName === SCOPE_STRANDS) {
      // Auto-detect format for Strands
      if (getBody(span) !== null) {
        return new CloudWatchSessionMapper()
      }
      return new StrandsInMemorySessionMapper()
    }
  }

  // Fallback: check if spans use the CloudWatch body format (no scope.name
  // but have body.input/output structure). This handles raw CloudWatch
  // log records that haven't been normalized by CloudWatchLogsParser.
  for (const span of spans) {
    if (getBody(span) !== null) {
      return new CloudWatchSessionMapper()
    }
  }

  // Default to StrandsInMemorySessionMapper
  return new StrandsInMemorySessionMapper()
}

/**
 * Extract body from span, handling both normalized and raw formats.
 *
 * Normalized format: span_events[].body
 * Raw format: span.body directly
 */
export function getBody(span: NormalizedSpan): Record<string, any> | null {
  // Try normalized format first (span_events[].body)
  const spanEvents = span.span_events ?? []
  for (const event of spanEvents) {
    const body = event.body
    if (typeof body === 'object' && body !== null && ('input' in body || 'output' in body)) {
      return body
    }
  }

  // Fall back to raw format (body directly on span/record)
  const body = span.body
  if (typeof body === 'object' && body !== null) {
    return body
  }

  return null
}

/**
 * Extract the instrumentation scope name from a span or event.
 *
 * Handles:
 * - Dict-based spans with scope.name
 * - Dict-based events with attributes.event.name (CloudWatch format)
 * - ReadableSpan objects with instrumentationScope
 *
 * @param span - A span/event dictionary or ReadableSpan object
 * @returns The scope name, or empty string if not found
 */
export function getScopeName(span: unknown): string {
  if (typeof span !== 'object' || span === null) return ''
  const value = span as Record<string, any>

  // Try scope.name first (standard OTEL span format)
  const scope = value.scope
  if (typeof scope === 'object' && scope !== null) {
    const scopeName = scope.name ?? ''
    if (scopeName) return scopeName
  }

  // Handle ReadableSpan objects (OpenTelemetry SDK)
  const instrumentationScope = value.instrumentationScope ?? value.instrumentation_scope
  if (typeof instrumentationScope === 'object' && instrumentationScope !== null) {
    const name = instrumentationScope.name ?? ''
    if (name) return name
  }

  // Try attributes.event.name (CloudWatch event format)
  const attrs = value.attributes
  if (typeof attrs === 'object' && attrs !== null) {
    const eventName = attrs['event.name'] ?? ''
    if (eventName) return eventName
  }

  return ''
}

function hexId(value: unknown, width: number): string {
  if (typeof value === 'string') return value.padStart(width, '0')
  if (typeof value === 'number' || typeof value === 'bigint') return BigInt(value).toString(16).padStart(width, '0')
  return ''.padStart(width, '0')
}

/**
 * Convert OpenTelemetry ReadableSpan objects to dict format.
 *
 * This utility converts spans from the OpenTelemetry SDK's InMemorySpanExporter
 * (which returns ReadableSpan objects) to the dict format expected by mappers.
 *
 * @param spans - Iterable of ReadableSpan objects from InMemorySpanExporter
 * @returns List of span dictionaries ready for use with mappers
 */
export function readableSpansToDicts(spans: Iterable<any>): NormalizedSpan[] {
  const result: NormalizedSpan[] = []
  for (const span of spans) {
    const context = span.spanContext?.() ?? span.context ?? {}
    const parent = span.parentSpanContext ?? span.parent
    const spanDict: NormalizedSpan = {
      trace_id: hexId(context.traceId ?? context.trace_id, 32),
      span_id: hexId(context.spanId ?? context.span_id, 16),
      parent_span_id: parent ? hexId(parent.spanId ?? parent.span_id, 16) : null,
      name: span.name ?? '',
      start_time: span.startTime ?? span.start_time ?? 0,
      end_time: span.endTime ?? span.end_time ?? 0,
      attributes: span.attributes ? { ...span.attributes } : {},
      scope: {
        name: getScopeName(span),
        version: span.instrumentationScope?.version ?? span.instrumentation_scope?.version ?? '',
      },
      status: { code: span.status?.code ?? span.status?.statusCode ?? span.status?.status_code?.name ?? 'UNSET' },
      span_events: [],
    }

    // Convert events
    if (span.events) {
      for (const event of span.events) {
        spanDict.span_events!.push({
          event_name: event.name,
          timestamp: event.time ?? event.timestamp,
          attributes: event.attributes ? { ...event.attributes } : {},
        })
      }
    }

    result.push(spanDict)
  }
  return result
}
