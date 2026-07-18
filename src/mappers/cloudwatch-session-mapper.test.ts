/** Tests for CloudWatchSessionMapper — body-format CW log record → Session conversion. */

import { beforeEach, describe, expect, it } from 'vitest'
import { CloudWatchSessionMapper } from './cloudwatch-session-mapper.js'
import { AgentInvocationSpan, InferenceSpan, ToolExecutionSpan } from '../types/trace.js'
import { makeAssistantTextMessage, makeLogRecord, makeUserMessage } from './cloudwatch-helpers.js'

let mapper: CloudWatchSessionMapper
beforeEach(() => {
  mapper = new CloudWatchSessionMapper()
})

// --- Helpers for body-format log records ---

/** Build an assistant output message with a toolUse block. */
function makeAssistantToolUseMessage(
  toolName: string,
  toolInput: Record<string, unknown>,
  toolUseId: string,
): Record<string, any> {
  return {
    role: 'assistant',
    content: {
      message: JSON.stringify([{ toolUse: { name: toolName, input: toolInput, toolUseId } }]),
      finish_reason: 'tool_use',
    },
  }
}

/** Build a tool result input message with double-encoded content. */
function makeToolResultMessage(toolUseId: string, resultText: string): Record<string, any> {
  return {
    role: 'tool',
    content: {
      content: JSON.stringify([{ toolResult: { content: [{ text: resultText }], toolUseId } }]),
    },
  }
}

// --- Span conversion (body-based parsing) ---

describe('SpanConversion', () => {
  it('single_record_produces_inference_span', () => {
    const record = makeLogRecord({
      inputMessages: [makeUserMessage('Hi')],
      outputMessages: [makeAssistantTextMessage('Hello!')],
    })
    const session = mapper.mapToSession([record], 'sess-1')
    const spans = session.traces[0]!.spans
    const inferenceSpans = spans.filter((s): s is InferenceSpan => s instanceof InferenceSpan)
    expect(inferenceSpans).toHaveLength(1)
    expect((inferenceSpans[0]!.messages[0]!.content[0] as any).text).toBe('Hi')
    expect((inferenceSpans[0]!.messages[1]!.content[0] as any).text).toBe('Hello!')
  })

  it('record_with_tool_use_and_result', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('Calculate 6*7')],
      outputMessages: [makeAssistantToolUseMessage('calculator', { expr: '6*7' }, 'tu-1')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [makeUserMessage('Calculate 6*7'), makeToolResultMessage('tu-1', '42')],
      outputMessages: [makeAssistantTextMessage('The answer is 42.')],
      timeNano: 2000,
    })
    const session = mapper.mapToSession([record1, record2], 'sess-1')
    const toolSpans = session.traces[0]!.spans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    expect(toolSpans).toHaveLength(1)
    expect(toolSpans[0]!.toolCall.name).toBe('calculator')
    expect(toolSpans[0]!.toolCall.arguments).toEqual({ expr: '6*7' })
    expect(toolSpans[0]!.toolResult.content).toBe('42')
  })

  it('agent_invocation_from_trace', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('Tell me a joke')],
      outputMessages: [makeAssistantTextMessage('Why did the chicken cross the road?')],
      timeNano: 1000,
    })
    const session = mapper.mapToSession([record1], 'sess-1')
    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    expect(agentSpans[0]!.userPrompt).toBe('Tell me a joke')
    expect(agentSpans[0]!.agentResponse).toBe('Why did the chicken cross the road?')
  })

  it('agent_invocation_extracts_tools', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('Search for X')],
      outputMessages: [makeAssistantToolUseMessage('web_search', { q: 'X' }, 'tu-1')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [makeUserMessage('Search for X'), makeToolResultMessage('tu-1', 'found X')],
      outputMessages: [makeAssistantTextMessage("Here's what I found about X.")],
      timeNano: 2000,
    })
    const session = mapper.mapToSession([record1, record2], 'sess-1')
    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    const toolNames = agentSpans[0]!.availableTools.map((t) => t.name)
    expect(toolNames).toContain('web_search')
  })

  it('double_encoded_content_parsed', () => {
    const record = makeLogRecord({
      inputMessages: [makeUserMessage('test double encoding')],
      outputMessages: [makeAssistantTextMessage('parsed correctly')],
    })
    const session = mapper.mapToSession([record], 'sess-1')
    const inferenceSpans = session.traces[0]!.spans.filter((s): s is InferenceSpan => s instanceof InferenceSpan)
    expect((inferenceSpans[0]!.messages[0]!.content[0] as any).text).toBe('test double encoding')
    expect((inferenceSpans[0]!.messages[1]!.content[0] as any).text).toBe('parsed correctly')
  })

  it('tool_call_matched_to_result_by_id', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('Do two things')],
      outputMessages: [makeAssistantToolUseMessage('tool_a', { x: 1 }, 'tu-a')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [makeUserMessage('Do two things'), makeToolResultMessage('tu-a', 'result-a')],
      outputMessages: [makeAssistantToolUseMessage('tool_b', { y: 2 }, 'tu-b')],
      timeNano: 2000,
    })
    const record3 = makeLogRecord({
      traceId: 't1',
      spanId: 's3',
      inputMessages: [
        makeUserMessage('Do two things'),
        makeToolResultMessage('tu-a', 'result-a'),
        makeToolResultMessage('tu-b', 'result-b'),
      ],
      outputMessages: [makeAssistantTextMessage('Both done.')],
      timeNano: 3000,
    })
    const session = mapper.mapToSession([record1, record2, record3], 'sess-1')
    const toolSpans = session.traces[0]!.spans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    expect(toolSpans).toHaveLength(2)
    const toolSpanByName = new Map(toolSpans.map((ts) => [ts.toolCall.name, ts]))
    expect(toolSpanByName.get('tool_a')!.toolResult.content).toBe('result-a')
    expect(toolSpanByName.get('tool_b')!.toolResult.content).toBe('result-b')
  })
})

// --- Session building ---

describe('SessionBuilding', () => {
  it('multiple_records_grouped_by_trace_id', () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        inputMessages: [makeUserMessage('q1')],
        outputMessages: [makeAssistantTextMessage('a1')],
      }),
      makeLogRecord({
        traceId: 't2',
        inputMessages: [makeUserMessage('q2')],
        outputMessages: [makeAssistantTextMessage('a2')],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')
    expect(session.sessionId).toBe('sess-1')
    expect(session.traces).toHaveLength(2)
    const traceIds = new Set(session.traces.map((t) => t.traceId))
    expect(traceIds).toEqual(new Set(['t1', 't2']))
  })

  it('multi_step_agent_loop', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('What is 6*7?')],
      outputMessages: [makeAssistantToolUseMessage('calculator', { expr: '6*7' }, 'tu-1')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [makeUserMessage('What is 6*7?'), makeToolResultMessage('tu-1', '42')],
      outputMessages: [makeAssistantTextMessage('The answer is 42.')],
      timeNano: 2000,
    })
    const session = mapper.mapToSession([record1, record2], 'sess-1')
    expect(session.traces).toHaveLength(1)
    const spans = session.traces[0]!.spans
    expect(spans.some((s) => s instanceof InferenceSpan)).toBe(true)
    expect(spans.some((s) => s instanceof ToolExecutionSpan)).toBe(true)
    expect(spans.some((s) => s instanceof AgentInvocationSpan)).toBe(true)
  })

  it('empty_records_list', () => {
    const session = mapper.mapToSession([], 'sess-1')
    expect(session.sessionId).toBe('sess-1')
    expect(session.traces).toEqual([])
  })

  it('record_with_no_body_skipped', () => {
    const records = [
      { traceId: 't1', spanId: 's1', timeUnixNano: 1000 },
      makeLogRecord({
        traceId: 't1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Hello!')],
        timeNano: 2000,
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')
    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans.length).toBeGreaterThan(0)
  })
})

// --- Regression tests: multi-block toolResult.content ---

/** Build a tool result message with arbitrary content blocks. */
function makeMultiBlockToolResultMessage(toolUseId: string, contentBlocks: Record<string, any>[]): Record<string, any> {
  return {
    role: 'tool',
    content: { content: JSON.stringify([{ toolResult: { content: contentBlocks, toolUseId } }]) },
  }
}

describe('MultiBlockToolResult', () => {
  it('multi_text_blocks_joined', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('hi')],
      outputMessages: [makeAssistantToolUseMessage('tool_x', {}, 'tu-1')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [
        makeUserMessage('hi'),
        makeMultiBlockToolResultMessage('tu-1', [{ text: 'first' }, { text: 'second' }]),
      ],
      outputMessages: [makeAssistantTextMessage('ok')],
      timeNano: 2000,
    })
    const session = mapper.mapToSession([record1, record2], 'sess-1')
    const toolSpans = session.traces[0]!.spans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    expect(toolSpans).toHaveLength(1)
    expect(toolSpans[0]!.toolResult.content).toBe('first\nsecond')
  })

  it('text_and_json_blocks_joined', () => {
    const record1 = makeLogRecord({
      traceId: 't1',
      spanId: 's1',
      inputMessages: [makeUserMessage('hi')],
      outputMessages: [makeAssistantToolUseMessage('tool_y', {}, 'tu-2')],
      timeNano: 1000,
    })
    const record2 = makeLogRecord({
      traceId: 't1',
      spanId: 's2',
      inputMessages: [
        makeUserMessage('hi'),
        makeMultiBlockToolResultMessage('tu-2', [{ text: 'val:' }, { json: { x: 1 } }]),
      ],
      outputMessages: [makeAssistantTextMessage('ok')],
      timeNano: 2000,
    })
    const session = mapper.mapToSession([record1, record2], 'sess-1')
    const toolSpans = session.traces[0]!.spans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    expect(toolSpans).toHaveLength(1)
    // Python: 'val:\n{"x": 1}'; JS compact JSON.
    expect(toolSpans[0]!.toolResult.content).toBe('val:\n{"x":1}')
  })
})
