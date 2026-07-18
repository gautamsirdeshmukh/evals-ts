/** Tests for mapper utility functions. */

import { describe, expect, it } from 'vitest'
import {
  CloudWatchSessionMapper,
  LangChainOtelSessionMapper,
  OpenInferenceSessionMapper,
  StrandsInMemorySessionMapper,
  detectOtelMapper,
  getScopeName,
  joinToolResultContent,
  readableSpansToDicts,
} from './index.js'

describe('joinToolResultContent', () => {
  it('empty_list', () => {
    expect(joinToolResultContent([])).toBe('')
  })

  it('none_input', () => {
    expect(joinToolResultContent(null)).toBe('')
  })

  it('non_list_input', () => {
    expect(joinToolResultContent('raw string')).toBe('raw string')
  })

  it('single_text_block', () => {
    expect(joinToolResultContent([{ text: 'hello' }])).toBe('hello')
  })

  it('multi_text_blocks', () => {
    expect(joinToolResultContent([{ text: 'a' }, { text: 'b' }])).toBe('a\nb')
  })

  it('json_block', () => {
    // Python json.dumps → '{"k": 1}'; JS JSON.stringify is compact.
    expect(joinToolResultContent([{ json: { k: 1 } }])).toBe('{"k":1}')
  })

  it('json_block_sort_keys', () => {
    // Sorted keys (matching json.dumps(sort_keys=True)); JS compact separators.
    expect(joinToolResultContent([{ json: { b: 2, a: 1 } }])).toBe('{"a":1,"b":2}')
  })

  it('image_placeholder', () => {
    expect(joinToolResultContent([{ image: {} }])).toBe('[image]')
  })

  it('document_placeholder', () => {
    expect(joinToolResultContent([{ document: {} }])).toBe('[document]')
  })

  it('video_placeholder', () => {
    expect(joinToolResultContent([{ video: {} }])).toBe('[video]')
  })

  it('unknown_key_silently_dropped', () => {
    expect(joinToolResultContent([{ unknown_type: 'value' }])).toBe('')
  })

  it('text_none_value_no_crash', () => {
    expect(joinToolResultContent([{ text: null }])).toBe('')
  })

  it('text_none_value_with_sibling', () => {
    expect(joinToolResultContent([{ text: null }, { text: 'ok' }])).toBe('ok')
  })

  it('text_non_str_coerced', () => {
    expect(joinToolResultContent([{ text: 123 }])).toBe('123')
  })

  it('non_dict_block', () => {
    expect(joinToolResultContent([42])).toBe('42')
  })

  it('mixed_blocks', () => {
    const result = joinToolResultContent([{ text: 'label:' }, { json: { v: 1 } }, { image: {} }])
    // Python: 'label:\n{"v": 1}\n[image]'; JS compact JSON.
    expect(result).toBe('label:\n{"v":1}\n[image]')
  })

  it('empty_string_input', () => {
    expect(joinToolResultContent('')).toBe('')
  })

  it('integer_zero_input', () => {
    // int 0 is not None and not an empty list, so it coerces to "0"
    expect(joinToolResultContent(0)).toBe('0')
  })

  it('false_input', () => {
    // False is not None and not an empty list, so it coerces to "False"
    expect(joinToolResultContent(false)).toBe('False')
  })

  it('block_with_multiple_keys_prefers_text', () => {
    // When a block has multiple keys, 'text' wins (first match in if/elif chain)
    const result = joinToolResultContent([{ text: 'hello', json: { x: 1 } }])
    expect(result).toBe('hello')
  })

  it('json_block_none_value', () => {
    // JSON serialization of null is 'null', included in output
    expect(joinToolResultContent([{ json: null }])).toBe('null')
  })

  it('json_block_inf_serialized', () => {
    // JS JSON.stringify(Infinity) → "null"; the join still contains "after".
    const result = joinToolResultContent([{ json: Infinity }, { text: 'after' }])
    expect(result.includes('after')).toBe(true)
  })

  it('text_empty_string_block_filtered', () => {
    // An empty-string text block is silently filtered by the join guard
    expect(joinToolResultContent([{ text: '' }])).toBe('')
  })

  it('text_empty_string_block_with_sibling', () => {
    expect(joinToolResultContent([{ text: '' }, { text: 'ok' }])).toBe('ok')
  })

  it('bare_dict_not_in_list', () => {
    // A bare dict (not wrapped in a list) is coerced to str (Python repr form)
    const result = joinToolResultContent({ text: 'hello' })
    expect(result).toBe("{'text': 'hello'}")
  })
})

/** Build a minimal span dict for testing. */
function makeSpanDict(
  options: {
    scopeName?: string
    attributes?: Record<string, any> | null
    spanEvents?: Record<string, any>[] | null
  } = {},
): Record<string, any> {
  const { scopeName = 'test.scope', attributes = null, spanEvents = null } = options
  return {
    trace_id: 'trace-1',
    span_id: 'span-1',
    scope: { name: scopeName, version: '0.1.0' },
    attributes: attributes ?? {},
    span_events: spanEvents ?? [],
  }
}

describe('getScopeName', () => {
  it('extracts_from_scope_dict', () => {
    const span = makeSpanDict({ scopeName: 'test.scope' })
    expect(getScopeName(span)).toBe('test.scope')
  })

  it('extracts_from_attributes_event_name', () => {
    const span = {
      scope: { name: '' },
      attributes: { 'event.name': 'fallback.scope' },
    }
    expect(getScopeName(span)).toBe('fallback.scope')
  })

  it('returns_empty_for_missing_scope', () => {
    const span = { attributes: {} }
    expect(getScopeName(span)).toBe('')
  })

  it('handles_non_dict_input', () => {
    class FakeSpan {}
    const span = new FakeSpan()
    expect(getScopeName(span)).toBe('')
  })
})

describe('detectOtelMapper', () => {
  it('empty_spans_returns_strands_mapper', () => {
    const mapper = detectOtelMapper([])
    expect(mapper).toBeInstanceOf(StrandsInMemorySessionMapper)
  })

  it('detects_langchain_traceloop_scope', () => {
    const spans = [makeSpanDict({ scopeName: 'opentelemetry.instrumentation.langchain' })]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(LangChainOtelSessionMapper)
  })

  it('detects_openinference_scope', () => {
    const spans = [makeSpanDict({ scopeName: 'openinference.instrumentation.langchain' })]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(OpenInferenceSessionMapper)
  })

  it('detects_strands_cloudwatch_format', () => {
    const spans = [
      makeSpanDict({
        scopeName: 'strands.telemetry.tracer',
        spanEvents: [
          {
            body: {
              input: { messages: [] },
              output: { messages: [] },
            },
          },
        ],
      }),
    ]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(CloudWatchSessionMapper)
  })

  it('detects_strands_in_memory_format', () => {
    const spans = [
      makeSpanDict({
        scopeName: 'strands.telemetry.tracer',
        attributes: { 'gen_ai.operation.name': 'chat' },
      }),
    ]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(StrandsInMemorySessionMapper)
  })

  it('defaults_to_strands_mapper_for_unknown_scope', () => {
    const spans = [makeSpanDict({ scopeName: 'unknown.scope' })]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(StrandsInMemorySessionMapper)
  })

  it('skips_spans_without_scope', () => {
    const spans = [
      { trace_id: 't1', span_id: 's1' }, // No scope
      makeSpanDict({ scopeName: 'openinference.instrumentation.langchain' }),
    ]
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(OpenInferenceSessionMapper)
  })
})

describe('readableSpansToDicts', () => {
  it('converts_readable_spans', () => {
    const mockSpan = {
      context: { trace_id: 0xabcd1234, span_id: 0x5678 },
      parent: null,
      name: 'test-span',
      start_time: 1700000000000000000,
      end_time: 1700000001000000000,
      attributes: { key: 'value' },
      instrumentation_scope: { name: 'test.scope', version: '1.0' },
      status: { status_code: { name: 'OK' } },
      events: [],
    }

    const result = readableSpansToDicts([mockSpan])

    expect(result).toHaveLength(1)
    expect(result[0]!.trace_id).toBe('000000000000000000000000abcd1234')
    expect(result[0]!.span_id).toBe('0000000000005678')
    expect(result[0]!.parent_span_id).toBeNull()
    expect(result[0]!.name).toBe('test-span')
    expect(result[0]!.attributes).toEqual({ key: 'value' })
    expect(result[0]!.scope!.name).toBe('test.scope')
    expect(result[0]!.span_events).toEqual([])
  })

  it('converts_span_with_parent', () => {
    const mockSpan = {
      context: { trace_id: 0xabcd, span_id: 0x1234 },
      parent: { span_id: 0x5678 },
      name: 'child-span',
      start_time: 0,
      end_time: 0,
      attributes: {},
      instrumentation_scope: { name: 'test', version: '1.0' },
      status: { status_code: { name: 'OK' } },
      events: [],
    }

    const result = readableSpansToDicts([mockSpan])

    expect(result[0]!.parent_span_id).toBe('0000000000005678')
  })

  it('converts_span_events', () => {
    const mockEvent = {
      name: 'test.event',
      timestamp: 1700000000500000000,
      attributes: { event_key: 'event_value' },
    }

    const mockSpan = {
      context: { trace_id: 0xabcd, span_id: 0x1234 },
      parent: null,
      name: 'span',
      start_time: 0,
      end_time: 0,
      attributes: {},
      instrumentation_scope: { name: 'test', version: '1.0' },
      status: { status_code: { name: 'OK' } },
      events: [mockEvent],
    }

    const result = readableSpansToDicts([mockSpan])

    expect(result[0]!.span_events).toHaveLength(1)
    expect(result[0]!.span_events![0]!.event_name).toBe('test.event')
    expect(result[0]!.span_events![0]!.attributes).toEqual({ event_key: 'event_value' })
  })

  it('handles_empty_list', () => {
    const result = readableSpansToDicts([])
    expect(result).toEqual([])
  })
})
