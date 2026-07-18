/**
 * SessionMapper - Base contract for mapping telemetry data to Session format
 */

import type { Session } from '../types/trace.js'

/**
 * A normalized span dictionary.
 *
 * This mirrors the plain-`dict` span shape used throughout the Python mappers.
 * Keys are snake_case to match the on-the-wire / normalized telemetry format
 * (e.g. the output of {@link readableSpansToDicts} and {@link CloudWatchLogsParser}).
 */
export interface NormalizedSpan {
  trace_id?: string
  span_id?: string
  parent_span_id?: string | null
  name?: string
  start_time?: unknown
  end_time?: unknown
  attributes?: Record<string, any>
  scope?: { name?: string; version?: string }
  status?: { code?: string }
  span_events?: Record<string, any>[]
  body?: Record<string, any>
  [key: string]: any
}

/** Base class for mapping telemetry data to Session format for evaluation. */
export interface SessionMapper<Data = any> {
  /**
   * Map trace data to Session format.
   *
   * @param data - Trace data in various formats:
   *   - Flat list of spans: [{"trace_id": "x", "span_id": "y", ...}, ...]
   *   - Grouped by trace_id: {"trace_1": [spans], "trace_2": [spans]}
   *   - List of trace objects: [{"trace_id": "x", "spans": [...]}, ...]
   * @param sessionId - Session identifier
   * @returns Session object ready for evaluation
   */
  mapToSession(data: Data, sessionId: string): Session
}

/**
 * Normalize various input formats to a flat list of spans.
 *
 * Accepts:
 * - Flat list of spans: [{"trace_id": "x", "span_id": "y", ...}, ...]
 * - Grouped by trace_id: {"trace_1": [spans], "trace_2": [spans]}
 * - List of trace objects: [{"trace_id": "x", "spans": [...]}, ...]
 *
 * @returns Flat list of span dictionaries
 */
export function normalizeToFlatSpans(data: any): NormalizedSpan[] {
  if (!data) {
    return []
  }

  // Case 1: Grouped by trace_id: {"trace_1": [spans], "trace_2": [spans]}
  if (!Array.isArray(data) && typeof data === 'object') {
    const result: NormalizedSpan[] = []
    for (const value of Object.values(data as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        result.push(...value.filter((span): span is NormalizedSpan => isDict(span)))
      }
    }
    return result
  }

  // Case 2: List input
  if (Array.isArray(data)) {
    // Check if it's a list of trace objects with "spans" key
    // by looking for any element with "spans"
    const hasSpansKey = data.some((item) => isDict(item) && 'spans' in item)

    if (hasSpansKey) {
      // List of trace objects: [{"trace_id": "x", "spans": [...]}, ...]
      const result: NormalizedSpan[] = []
      for (const trace of data) {
        if (isDict(trace)) {
          const spans = (trace as Record<string, unknown>).spans ?? []
          if (Array.isArray(spans)) {
            result.push(...spans.filter((span): span is NormalizedSpan => isDict(span)))
          }
        }
      }
      return result
    }
    // Flat list of spans: [{"trace_id": "x", "span_id": "y", ...}, ...]
    return data.filter((item): item is NormalizedSpan => isDict(item))
  }

  // Fallback for unexpected types
  return []
}

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
