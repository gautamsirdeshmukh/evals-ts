/** Tests for failure detector. */

import { BedrockModel, ContextWindowOverflowError, type Model } from '@strands-agents/sdk'
import { describe, expect, it } from 'vitest'
import { ConfidenceLevel, FailureOutput } from '../types/detector.js'
import {
  AgentInvocationSpan,
  InferenceSpan,
  Session,
  SpanInfo,
  type Span,
  TextContent,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  Trace,
  UserMessage,
} from '../types/trace.js'
import { detectFailures, extractJson, getPromptOverheadTokens, parseTextResult } from './failure-detector.js'
import { groupSpansIntoTraces, isContextExceeded, resolveModel, serializeSession, serializeSpans } from './utils.js'

function spanInfo(spanId = 'span_1'): SpanInfo {
  const now = new Date()
  return new SpanInfo({ sessionId: 'sess_1', spanId, traceId: 'trace_1', startTime: now, endTime: now })
}

function makeSession(spans?: Span[]): Session {
  const resolvedSpans = spans ?? [
    new AgentInvocationSpan({
      spanInfo: spanInfo('span_1'),
      userPrompt: 'Hello',
      agentResponse: 'Hi there',
      availableTools: [new ToolConfig({ name: 'search' })],
    }),
    new InferenceSpan({
      spanInfo: spanInfo('span_2'),
      messages: [new UserMessage({ content: [new TextContent({ text: 'Hello' })] })],
    }),
  ]
  return new Session({
    sessionId: 'sess_1',
    traces: [new Trace({ traceId: 'trace_1', sessionId: 'sess_1', spans: resolvedSpans })],
  })
}

function makeJsonResponse(errors: Record<string, unknown>[]): string {
  return JSON.stringify({ errors })
}

/**
 * A stub Model whose stream() emits the queued text responses (or throws a
 * queued Error) one call at a time. Mirrors patching `_call_model` in Python.
 */
function streamingModel(responses: (string | Error)[]): { model: Model; calls: () => number } {
  let callCount = 0
  const model = {
    updateConfig() {},
    getConfig() {
      return {}
    },
    async *stream() {
      const response = responses[callCount]
      callCount += 1
      if (response instanceof Error) throw response
      yield {
        type: 'modelContentBlockDeltaEvent' as const,
        delta: { type: 'textDelta' as const, text: response ?? '{"errors":[]}' },
      }
    },
  } as unknown as Model

  return { model, calls: () => callCount }
}

function makeToolSpanWithTrace(spanId: string, traceId: string): ToolExecutionSpan {
  const now = new Date()
  return new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'sess_1', spanId, traceId, startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 't', arguments: {} }),
    toolResult: new ToolResult({ content: 'ok' }),
  })
}

describe('resolveModel', () => {
  it('test_resolve_model_none', () => {
    const model = resolveModel(null)
    expect(model).toBeInstanceOf(BedrockModel)
  })

  it('test_resolve_model_string', () => {
    const model = resolveModel('us.anthropic.claude-sonnet-4-20250514-v1:0')
    expect(model).toBeInstanceOf(BedrockModel)
  })

  it('test_resolve_model_instance', () => {
    const mockModel = {} as Model
    expect(resolveModel(mockModel)).toBe(mockModel)
  })
})

describe('extractJson', () => {
  it('test_extract_json_raw', () => {
    expect(extractJson('{"errors": []}')).toBe('{"errors": []}')
  })

  it('test_extract_json_markdown_fenced', () => {
    const text = 'Here is the result:\n```json\n{"errors": []}\n```'
    expect(extractJson(text)).toBe('{"errors": []}')
  })

  it('test_extract_json_markdown_fenced_no_lang', () => {
    const text = 'Result:\n```\n{"errors": []}\n```'
    expect(extractJson(text)).toBe('{"errors": []}')
  })

  it('test_extract_json_with_surrounding_text', () => {
    const text = 'I found these failures:\n```json\n{"errors": [{"location": "s1"}]}\n```\nDone.'
    expect(extractJson(text)).toContain('"errors"')
  })
})

describe('parseTextResult', () => {
  it('test_parse_text_result_basic', () => {
    const text = makeJsonResponse([
      {
        location: 'span_1',
        category: ['hallucination-category-hall-usage'],
        confidence: ['high'],
        evidence: ['Agent claimed to use tool without calling it'],
      },
    ])
    const result = parseTextResult(text)
    expect(result).toHaveLength(1)
    expect(result[0]!.spanId).toBe('span_1')
    expect(result[0]!.category).toEqual(['hallucination-category-hall-usage'])
    expect(result[0]!.confidence).toEqual([0.9])
    expect(result[0]!.evidence).toEqual(['Agent claimed to use tool without calling it'])
  })

  it('test_parse_text_result_multiple_modes', () => {
    const text = makeJsonResponse([
      {
        location: 'span_1',
        category: ['error_a', 'error_b'],
        confidence: ['low', 'high'],
        evidence: ['ev_a', 'ev_b'],
      },
    ])
    const result = parseTextResult(text)
    expect(result).toHaveLength(1)
    expect(result[0]!.category).toHaveLength(2)
    expect(result[0]!.confidence).toEqual([0.5, 0.9])
  })

  it('test_parse_text_result_mismatched_arrays', () => {
    const text = makeJsonResponse([
      {
        location: 'span_1',
        category: ['error_a', 'error_b'],
        confidence: ['high'],
        evidence: ['only one'],
      },
    ])
    const result = parseTextResult(text)
    expect(result).toHaveLength(0) // skipped due to mismatch
  })

  it('test_parse_text_result_empty', () => {
    const result = parseTextResult(makeJsonResponse([]))
    expect(result).toEqual([])
  })

  it('test_parse_text_result_markdown_fenced', () => {
    const errors = [{ location: 's1', category: ['err'], confidence: ['high'], evidence: ['ev'] }]
    const text = '```json\n' + JSON.stringify({ errors }) + '\n```'
    const result = parseTextResult(text)
    expect(result).toHaveLength(1)
    expect(result[0]!.spanId).toBe('s1')
  })

  it('test_parse_text_result_malformed_json', () => {
    expect(parseTextResult('this is not json at all')).toEqual([])
  })

  it('test_parse_text_result_invalid_schema', () => {
    expect(parseTextResult('{"wrong_key": "wrong_value"}')).toEqual([])
  })

  it('test_parse_text_result_partial_json', () => {
    expect(parseTextResult('{"errors": [{"location": "s1", "category":')).toEqual([])
  })
})

describe('isContextExceeded', () => {
  it('test_is_context_exceeded_strands_exception', () => {
    expect(isContextExceeded(new ContextWindowOverflowError('too big'))).toBe(true)
  })

  it('test_is_context_exceeded_string_match', () => {
    expect(isContextExceeded(new Error('The context window is exceeded'))).toBe(true)
    expect(isContextExceeded(new Error('Input too long for model'))).toBe(true)
    expect(isContextExceeded(new Error('max_tokens limit reached'))).toBe(true)
    expect(isContextExceeded(new Error('context length exceeded'))).toBe(true)
    expect(isContextExceeded(new Error('input too large for this model'))).toBe(true)
  })

  it('test_is_context_exceeded_unrelated', () => {
    expect(isContextExceeded(new Error('Something else went wrong'))).toBe(false)
    expect(isContextExceeded(new Error('bad value'))).toBe(false)
    // "context" alone should NOT match -- must be "context window" or "context length"
    expect(isContextExceeded(new Error('invalid context parameter'))).toBe(false)
    expect(isContextExceeded(new Error('missing context'))).toBe(false)
  })
})

describe('serialization', () => {
  it('test_serialize_session', () => {
    const result = serializeSession(makeSession())
    expect(result).toContain('sess_1')
    expect(result).toContain('span_1')
  })

  it('test_serialize_spans', () => {
    const span = new ToolExecutionSpan({
      spanInfo: spanInfo('span_10'),
      toolCall: new ToolCall({ name: 'test', arguments: {} }),
      toolResult: new ToolResult({ content: 'ok' }),
    })
    const result = serializeSpans([span])
    expect(result).toContain('sess_1')
    expect(result).toContain('span_10')
  })

  it('test_serialize_spans_preserves_trace_structure', () => {
    const now = new Date()
    const spanA = new ToolExecutionSpan({
      spanInfo: new SpanInfo({ sessionId: 'sess_1', spanId: 's1', traceId: 'trace_A', startTime: now, endTime: now }),
      toolCall: new ToolCall({ name: 't', arguments: {} }),
      toolResult: new ToolResult({ content: 'ok' }),
    })
    const spanB = new ToolExecutionSpan({
      spanInfo: new SpanInfo({ sessionId: 'sess_1', spanId: 's2', traceId: 'trace_B', startTime: now, endTime: now }),
      toolCall: new ToolCall({ name: 't', arguments: {} }),
      toolResult: new ToolResult({ content: 'ok' }),
    })
    const spanA2 = new ToolExecutionSpan({
      spanInfo: new SpanInfo({ sessionId: 'sess_1', spanId: 's3', traceId: 'trace_A', startTime: now, endTime: now }),
      toolCall: new ToolCall({ name: 't', arguments: {} }),
      toolResult: new ToolResult({ content: 'ok' }),
    })

    const result = JSON.parse(serializeSpans([spanA, spanB, spanA2])) as Record<string, any>[]

    // Result is now a bare traces array
    expect(result).toHaveLength(2)
    const traceIds = result.map((t) => t.trace_id)
    expect(traceIds).toContain('trace_A')
    expect(traceIds).toContain('trace_B')

    const traceA = result.find((t) => t.trace_id === 'trace_A')!
    const spanIds = (traceA.spans as Record<string, any>[]).map((s) => s.span_info.span_id)
    expect(spanIds).toEqual(['s1', 's3'])
  })

  it('test_group_spans_into_traces_preserves_order', () => {
    const spans = [
      makeToolSpanWithTrace('s1', 'trace_B'),
      makeToolSpanWithTrace('s2', 'trace_A'),
      makeToolSpanWithTrace('s3', 'trace_B'),
    ]
    const traces = groupSpansIntoTraces(spans)
    expect(traces).toHaveLength(2)
    expect(traces[0]!.trace_id).toBe('trace_B')
    expect(traces[1]!.trace_id).toBe('trace_A')
    expect((traces[0]!.spans as unknown[]).length).toBe(2)
    expect((traces[1]!.spans as unknown[]).length).toBe(1)
  })
})

describe('detectFailures', () => {
  it('test_detect_failures_no_failures', async () => {
    const { model } = streamingModel([makeJsonResponse([])])
    const output = await detectFailures(makeSession(), { model })

    expect(output).toBeInstanceOf(FailureOutput)
    expect(output.sessionId).toBe('sess_1')
    expect(output.failures).toEqual([])
  })

  it('test_detect_failures_with_failures', async () => {
    const { model } = streamingModel([
      makeJsonResponse([
        {
          location: 'span_1',
          category: ['hallucination-category-hall-usage'],
          confidence: ['high'],
          evidence: ['Fabricated tool output'],
        },
      ]),
    ])
    const output = await detectFailures(makeSession(), { model })

    expect(output.failures).toHaveLength(1)
    expect(output.failures[0]!.spanId).toBe('span_1')
    expect(output.failures[0]!.confidence).toEqual([0.9])
  })

  it('test_detect_failures_confidence_threshold', async () => {
    const { model } = streamingModel([
      makeJsonResponse([
        { location: 'span_1', category: ['err_a'], confidence: ['low'], evidence: ['weak'] },
        { location: 'span_2', category: ['err_b'], confidence: ['high'], evidence: ['strong'] },
      ]),
    ])
    const output = await detectFailures(makeSession(), { model, confidenceThreshold: ConfidenceLevel.Medium })

    // "low" is below "medium" threshold
    expect(output.failures).toHaveLength(1)
    expect(output.failures[0]!.spanId).toBe('span_2')
  })

  it('test_detect_failures_per_mode_filtering', async () => {
    const { model } = streamingModel([
      makeJsonResponse([
        {
          location: 'span_1',
          category: ['hallucination', 'repetition'],
          confidence: ['high', 'low'],
          evidence: ['fabricated response', 'minor repeat'],
        },
      ]),
    ])
    const output = await detectFailures(makeSession(), { model, confidenceThreshold: ConfidenceLevel.Medium })

    // Span is kept (has a high-confidence mode) but low-confidence mode is pruned
    expect(output.failures).toHaveLength(1)
    expect(output.failures[0]!.category).toEqual(['hallucination'])
    expect(output.failures[0]!.confidence).toEqual([0.9])
    expect(output.failures[0]!.category).not.toContain('repetition')
  })

  it('test_detect_failures_context_overflow_fallback', async () => {
    // First call raises context overflow, subsequent calls succeed (chunking)
    const { model } = streamingModel([
      new ContextWindowOverflowError('too big'),
      makeJsonResponse([]),
      makeJsonResponse([]),
    ])
    const output = await detectFailures(makeSession(), { model })

    expect(output).toBeInstanceOf(FailureOutput)
  })

  it('test_detect_failures_non_context_error_raises', async () => {
    const { model } = streamingModel([new Error('Something else broke')])
    await expect(detectFailures(makeSession(), { model })).rejects.toThrow(/Something else broke/)
  })

  it('test_detect_failures_passes_model', async () => {
    // A passed-in Model instance is resolved as-is and its stream() is invoked.
    let streamed = false
    const model = {
      updateConfig() {},
      getConfig() {
        return {}
      },
      async *stream() {
        streamed = true
        yield {
          type: 'modelContentBlockDeltaEvent' as const,
          delta: { type: 'textDelta' as const, text: makeJsonResponse([]) },
        }
      },
    } as unknown as Model
    await detectFailures(makeSession(), { model })
    expect(streamed).toBe(true)
  })
})

describe('promptOverhead', () => {
  it('test_prompt_overhead_is_positive', () => {
    const overhead = getPromptOverheadTokens()
    expect(overhead).toBeGreaterThan(200)
    expect(overhead).toBeLessThan(10_000)
  })
})
