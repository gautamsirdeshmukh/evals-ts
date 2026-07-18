/** Tests for CloudWatchLogsParser - raw CloudWatch logs → normalized span format. */

import { describe, expect, it } from 'vitest'
import { CloudWatchLogsParser, parseCloudWatchLogs } from './index.js'

/** Build a raw CloudWatch SPAN record (camelCase format). */
function makeSpanRecord(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string | null
    name?: string
    startTime?: number
    endTime?: number
    attributes?: Record<string, any> | null
    scopeName?: string
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    parentSpanId = null,
    name = 'test-span',
    startTime = 1700000000000000000,
    endTime = 1700000001000000000,
    attributes = null,
    scopeName = 'strands.telemetry.tracer',
  } = options
  const record: Record<string, any> = {
    traceId,
    spanId,
    name,
    startTimeUnixNano: startTime,
    endTimeUnixNano: endTime,
    attributes: attributes ?? {},
    scope: { name: scopeName, version: '0.1.0' },
    status: { code: 'OK' },
  }
  if (parentSpanId) {
    record.parentSpanId = parentSpanId
  }
  return record
}

/** Build a raw CloudWatch EVENT record. */
function makeEventRecord(
  options: {
    spanId?: string
    eventName?: string
    timeNano?: number
    attributes?: Record<string, any> | null
    body?: Record<string, any> | null
  } = {},
): Record<string, any> {
  const {
    spanId = 'span-1',
    eventName = 'strands.telemetry.tracer',
    timeNano = 1700000000500000000,
    attributes = null,
    body = null,
  } = options
  return {
    spanId,
    EventName: eventName,
    timeUnixNano: timeNano,
    attributes: attributes ?? {},
    body: body ?? {},
  }
}

// The parser's record-type predicates are private in the TS port. These tests
// exercise them by driving parse() with a single record and observing whether it
// is normalized as a span (has span_events container) or discarded/synthesized.
function isSpanViaParse(record: Record<string, any>): boolean {
  const parser = new CloudWatchLogsParser([record])
  return parser.parse().some((s) => (s.span_id ?? '') === (record.spanId ?? record.span_id))
}

describe('RecordTypeDetection', () => {
  it('span_record_detected', () => {
    // Record with start/end time is detected as span → parsed to one span dict.
    const record = makeSpanRecord()
    const result = new CloudWatchLogsParser([record]).parse()
    expect(result).toHaveLength(1)
    expect(result[0]!.span_id).toBe('span-1')
  })

  it('event_record_detected_by_event_name', () => {
    // Record with EventName is detected as event → synthesizes a span from it.
    const record = makeEventRecord()
    const result = new CloudWatchLogsParser([record]).parse()
    expect(result).toHaveLength(1)
    expect(result[0]!.span_events).toHaveLength(1)
  })

  it('event_record_detected_by_attributes_event_name', () => {
    const record = {
      spanId: 'span-1',
      attributes: { 'event.name': 'test.event' },
    }
    const result = new CloudWatchLogsParser([record]).parse()
    expect(result).toHaveLength(1)
    expect(result[0]!.span_events).toHaveLength(1)
  })

  it('invalid_record_not_detected', () => {
    // Invalid records are not detected as span or event → dropped entirely.
    const record = { foo: 'bar' }
    const result = new CloudWatchLogsParser([record]).parse()
    expect(result).toEqual([])
    expect(isSpanViaParse(record)).toBe(false)
  })
})

describe('SpanNormalization', () => {
  it('camel_case_to_snake_case', () => {
    const record = makeSpanRecord({ traceId: 't1', spanId: 's1', parentSpanId: 'p1' })
    const [normalized] = new CloudWatchLogsParser([record]).parse()

    expect(normalized!.trace_id).toBe('t1')
    expect(normalized!.span_id).toBe('s1')
    expect(normalized!.parent_span_id).toBe('p1')
  })

  it('timestamps_preserved', () => {
    const record = makeSpanRecord({ startTime: 1700000000000000000, endTime: 1700000001000000000 })
    const [normalized] = new CloudWatchLogsParser([record]).parse()

    expect(normalized!.start_time).toBe(1700000000000000000)
    expect(normalized!.end_time).toBe(1700000001000000000)
  })

  it('scope_normalized', () => {
    const record = makeSpanRecord({ scopeName: 'test.scope' })
    const [normalized] = new CloudWatchLogsParser([record]).parse()

    expect(normalized!.scope!.name).toBe('test.scope')
  })

  it('span_events_initialized_empty', () => {
    const record = makeSpanRecord()
    const [normalized] = new CloudWatchLogsParser([record]).parse()

    expect(normalized!.span_events).toEqual([])
  })
})

describe('EventNormalization', () => {
  it('event_name_extracted', () => {
    const record = makeEventRecord({ eventName: 'test.event' })
    const [span] = new CloudWatchLogsParser([record]).parse()

    expect(span!.span_events![0]!.event_name).toBe('test.event')
  })

  it('span_id_extracted', () => {
    const record = makeEventRecord({ spanId: 's1' })
    const [span] = new CloudWatchLogsParser([record]).parse()

    expect(span!.span_events![0]!.span_id).toBe('s1')
  })

  it('body_preserved', () => {
    const body = { input: { messages: [] }, output: { messages: [] } }
    const record = makeEventRecord({ body })
    const [span] = new CloudWatchLogsParser([record]).parse()

    expect(span!.span_events![0]!.body).toEqual(body)
  })
})

describe('ParserIntegration', () => {
  it('spans_with_events_associated', () => {
    const span = makeSpanRecord({ traceId: 't1', spanId: 's1' })
    const event = makeEventRecord({ spanId: 's1', body: { data: 'test' } })

    const parser = new CloudWatchLogsParser([span, event])
    const result = parser.parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.span_id).toBe('s1')
    expect(result[0]!.span_events).toHaveLength(1)
    expect(result[0]!.span_events![0]!.body).toEqual({ data: 'test' })
  })

  it('multiple_events_per_span', () => {
    const span = makeSpanRecord({ traceId: 't1', spanId: 's1' })
    const event1 = makeEventRecord({ spanId: 's1', timeNano: 1000 })
    const event2 = makeEventRecord({ spanId: 's1', timeNano: 2000 })

    const parser = new CloudWatchLogsParser([span, event1, event2])
    const result = parser.parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.span_events).toHaveLength(2)
  })

  it('synthetic_span_from_orphan_events', () => {
    const event = makeEventRecord({
      spanId: 's1',
      eventName: 'test.event',
      body: { input: { messages: [] }, output: { messages: [] } },
    })

    const parser = new CloudWatchLogsParser([event])
    const result = parser.parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.span_id).toBe('s1')
    expect(result[0]!.span_events).toHaveLength(1)
  })

  it('empty_logs', () => {
    const parser = new CloudWatchLogsParser([])
    const result = parser.parse()

    expect(result).toEqual([])
  })

  it('multiple_spans_multiple_traces', () => {
    const span1 = makeSpanRecord({ traceId: 't1', spanId: 's1' })
    const span2 = makeSpanRecord({ traceId: 't2', spanId: 's2' })

    const parser = new CloudWatchLogsParser([span1, span2])
    const result = parser.parse()

    expect(result).toHaveLength(2)
    const spanIds = new Set(result.map((s) => s.span_id))
    expect(spanIds).toEqual(new Set(['s1', 's2']))
  })
})

describe('ScopePreservation', () => {
  it('langchain_traceloop_scope_preserved', () => {
    const span = makeSpanRecord({
      scopeName: 'opentelemetry.instrumentation.langchain',
      attributes: { 'traceloop.span.kind': 'workflow' },
    })
    const result = new CloudWatchLogsParser([span]).parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.scope!.name).toBe('opentelemetry.instrumentation.langchain')
  })

  it('openinference_scope_preserved', () => {
    const span = makeSpanRecord({
      scopeName: 'openinference.instrumentation.langchain',
      attributes: { 'openinference.span.kind': 'CHAIN' },
    })
    const result = new CloudWatchLogsParser([span]).parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.scope!.name).toBe('openinference.instrumentation.langchain')
  })

  it('strands_scope_preserved', () => {
    const span = makeSpanRecord({ scopeName: 'strands.telemetry.tracer' })
    const result = new CloudWatchLogsParser([span]).parse()

    expect(result[0]!.scope!.name).toBe('strands.telemetry.tracer')
  })

  it('scope_preserved_with_events', () => {
    const span = makeSpanRecord({ spanId: 's1', scopeName: 'opentelemetry.instrumentation.langchain' })
    const event = makeEventRecord({ spanId: 's1', body: { data: 'test' } })

    const parser = new CloudWatchLogsParser([span, event])
    const result = parser.parse()

    expect(result[0]!.scope!.name).toBe('opentelemetry.instrumentation.langchain')
  })

  it('synthetic_span_picks_up_scope_from_raw_record', () => {
    // Event record that also has a scope field on it
    const eventWithScope = {
      spanId: 's1',
      EventName: 'test.event',
      timeUnixNano: 1000,
      attributes: {},
      body: { input: { messages: [] }, output: { messages: [] } },
      scope: { name: 'opentelemetry.instrumentation.langchain', version: '0.1' },
    }

    const parser = new CloudWatchLogsParser([eventWithScope])
    const result = parser.parse()

    expect(result).toHaveLength(1)
    expect(result[0]!.scope!.name).toBe('opentelemetry.instrumentation.langchain')
  })
})

describe('ConvenienceFunction', () => {
  it('parse_cloudwatch_logs_function', () => {
    const span = makeSpanRecord({ traceId: 't1', spanId: 's1' })
    const event = makeEventRecord({ spanId: 's1' })

    const result = parseCloudWatchLogs([span, event])

    expect(result).toHaveLength(1)
    expect(result[0]!.span_id).toBe('s1')
    expect(result[0]!.span_events).toHaveLength(1)
  })
})
