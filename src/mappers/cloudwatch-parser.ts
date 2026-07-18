/**
 * Parser for normalizing CloudWatch/ADOT logs to standard span format.
 *
 * This parser converts raw CloudWatch logs (which may contain spans, events, or both)
 * into the normalized format expected by mappers - matching the output of
 * `readableSpansToDicts()`.
 *
 * CloudWatch logs can have:
 * 1. SPAN records (with startTimeUnixNano, endTimeUnixNano) + EVENT records
 * 2. Only EVENT records (common for Strands telemetry)
 *
 * The parser handles both cases, creating synthetic spans from events when needed.
 */

import type { NormalizedSpan } from './session-mapper.js'

export const DEFAULT_SESSION_ID = 'default_session'

/**
 * Normalizes CloudWatch/ADOT logs to standard span dict format.
 *
 * Converts raw CloudWatch logs to match the output format of `readableSpansToDicts()`:
 * - snake_case field names (trace_id, span_id, parent_span_id)
 * - Events attached to spans as span_events[]
 * - Consistent structure regardless of input format
 *
 * @example
 * const rawLogs = cloudwatchProvider.fetchLogs()
 * const parser = new CloudWatchLogsParser(rawLogs)
 * const normalized = parser.parse()
 * const mapper = detectOtelMapper(normalized)
 * const session = mapper.mapToSession(normalized, sessionId)
 */
export class CloudWatchLogsParser {
  /** Raw JSON records from CloudWatch Logs Insights. */
  readonly rawLogs: Record<string, any>[]

  /**
   * Initialize parser with raw CloudWatch logs.
   *
   * @param rawLogs - List of raw JSON records from CloudWatch Logs Insights
   */
  constructor(rawLogs: Record<string, any>[]) {
    this.rawLogs = rawLogs
  }

  /**
   * Parse CloudWatch logs to normalized span format.
   *
   * @returns List of normalized span dicts matching readableSpansToDicts() format
   */
  parse(): NormalizedSpan[] {
    if (!this.rawLogs || this.rawLogs.length === 0) {
      return []
    }

    // Separate spans from events
    const spansById = new Map<string, NormalizedSpan>()
    const eventsBySpanId = new Map<string, Record<string, any>[]>()

    for (const record of this.rawLogs) {
      if (this.isEvent(record)) {
        const event = this.normalizeEvent(record)
        if (event) {
          const spanId = (event.span_id as string) ?? ''
          const list = eventsBySpanId.get(spanId) ?? []
          list.push(event)
          eventsBySpanId.set(spanId, list)
        }
      } else if (this.isSpan(record)) {
        const span = this.normalizeSpan(record)
        if (span) {
          spansById.set(span.span_id as string, span)
        }
      }
      // Skip other log records (application logs, etc.)
    }

    // If we have spans, associate events with them
    if (spansById.size > 0) {
      for (const [spanId, span] of spansById) {
        span.span_events = eventsBySpanId.get(spanId) ?? []
      }
      return [...spansById.values()]
    }

    // No spans - create synthetic spans from events
    // Group events by span_id to create one span per event group
    const result: NormalizedSpan[] = []
    for (const [spanId, events] of eventsBySpanId) {
      if (events.length === 0) {
        continue
      }
      // Use first event to create synthetic span
      const firstEvent = events[0]!
      const syntheticSpan = this.createSyntheticSpan(spanId, events, firstEvent)
      result.push(syntheticSpan)
    }

    return result
  }

  /**
   * Check if record is an OTEL event.
   *
   * Recognized patterns:
   * 1. Has explicit event name (EventName, eventName, or attributes.event.name)
   * 2. Has body dict with input/output keys (body-format OTEL log record)
   */
  private isEvent(record: Record<string, any>): boolean {
    if (typeof record !== 'object' || record === null) {
      return false
    }

    // Check various event name locations
    if ('EventName' in record || 'eventName' in record) {
      return true
    }

    const attrs = record.attributes ?? {}
    if (typeof attrs === 'object' && attrs !== null && 'event.name' in attrs) {
      return true
    }

    // Body-format records (body dict with input/output) are also events
    const body = record.body
    if (typeof body === 'object' && body !== null && ('input' in body || 'output' in body)) {
      return true
    }

    return false
  }

  /**
   * Check if record is an OTEL span.
   *
   * Recognized patterns:
   * 1. Has start/end timestamps (startTimeUnixNano/endTimeUnixNano or start_time/end_time)
   * 2. Already normalized format with span_events list (pass-through)
   */
  private isSpan(record: Record<string, any>): boolean {
    if (typeof record !== 'object' || record === null) {
      return false
    }

    // Spans have startTimeUnixNano or start_time
    const hasStart = 'startTimeUnixNano' in record || 'start_time' in record
    const hasEnd = 'endTimeUnixNano' in record || 'end_time' in record
    if (hasStart && hasEnd) {
      return true
    }

    // Already-normalized spans have span_events list
    if ('span_events' in record && Array.isArray(record.span_events)) {
      return true
    }

    return false
  }

  /** Normalize a CloudWatch event record. */
  private normalizeEvent(record: Record<string, any>): Record<string, any> | null {
    // Extract event name from various locations
    const eventName = record.EventName ?? record.eventName ?? record.attributes?.['event.name'] ?? ''

    // Extract span_id (camelCase in CloudWatch)
    const spanId = record.spanId ?? record.span_id ?? ''

    // Extract timestamp
    const timestamp = record.timeUnixNano ?? record.time_unix_nano ?? record.observedTimeUnixNano ?? 0

    return {
      event_name: eventName,
      span_id: spanId,
      timestamp,
      attributes: record.attributes ?? {},
      body: record.body ?? {},
    }
  }

  /** Normalize a CloudWatch span record to standard format. */
  private normalizeSpan(record: Record<string, any>): NormalizedSpan | null {
    // Normalize field names (camelCase → snake_case)
    const traceId = record.traceId ?? record.trace_id ?? ''
    const spanId = record.spanId ?? record.span_id ?? ''
    const parentSpanId = record.parentSpanId ?? record.parent_span_id ?? null

    // Normalize timestamps
    const startTime = record.startTimeUnixNano ?? record.start_time ?? 0
    const endTime = record.endTimeUnixNano ?? record.end_time ?? 0

    // Extract scope
    let scope = record.scope ?? {}
    if (typeof scope !== 'object' || scope === null) {
      scope = { name: '', version: '' }
    }

    // Extract status
    let status = record.status ?? {}
    if (typeof status !== 'object' || status === null) {
      status = { code: 'UNSET' }
    }

    return {
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: parentSpanId,
      name: record.name ?? '',
      start_time: startTime,
      end_time: endTime,
      attributes: record.attributes ?? {},
      scope: {
        name: scope.name ?? '',
        version: scope.version ?? '',
      },
      status: { code: status.code ?? 'UNSET' },
      span_events: record.span_events ?? [], // Preserve existing or populate later
    }
  }

  /** Create a synthetic span from events when no span records exist. */
  private createSyntheticSpan(
    spanId: string,
    events: Record<string, any>[],
    firstEvent: Record<string, any>,
  ): NormalizedSpan {
    // Get trace_id and scope from the raw logs
    let traceId = ''
    let scopeName = ''
    for (const record of this.rawLogs) {
      if (record.spanId === spanId || record.span_id === spanId) {
        traceId = traceId || record.traceId || record.trace_id || ''
        const rawScope = record.scope
        if (typeof rawScope === 'object' && rawScope !== null) {
          scopeName = scopeName || rawScope.name || ''
        }
      }
    }

    // Fall back to event name as scope hint
    if (!scopeName) {
      const eventName = firstEvent.event_name ?? ''
      scopeName = firstEvent.attributes?.['event.name'] ?? eventName
    }

    // Use event timestamp for span times
    const eventName = firstEvent.event_name ?? ''
    const timestamp = firstEvent.timestamp ?? 0

    return {
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: null,
      name: eventName,
      start_time: timestamp,
      end_time: timestamp,
      attributes: firstEvent.attributes ?? {},
      scope: {
        name: scopeName,
        version: '',
      },
      status: { code: 'OK' },
      span_events: events,
    }
  }
}

/**
 * Convenience function to parse CloudWatch logs.
 *
 * @param rawLogs - Raw CloudWatch log records
 * @returns Normalized span dicts matching readableSpansToDicts() format
 */
export function parseCloudWatchLogs(rawLogs: Record<string, any>[]): NormalizedSpan[] {
  return new CloudWatchLogsParser(rawLogs).parse()
}
