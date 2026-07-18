/** Tests for LangChainOtelSessionMapper - Traceloop/OpenLLMetry trace → Session conversion. */

import { beforeEach, describe, expect, it } from 'vitest'
import { LangChainOtelSessionMapper } from './index.js'
import { AgentInvocationSpan, InferenceSpan, ToolExecutionSpan } from '../types/trace.js'

const SCOPE_NAME = 'opentelemetry.instrumentation.langchain'

/** Build a normalized span dict for LangChain OTEL traces. */
function makeSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string | null
    name?: string
    attributes?: Record<string, any> | null
    spanEvents?: Record<string, any>[] | null
    startTime?: number
    endTime?: number
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    parentSpanId = null,
    name = 'test-span',
    attributes = null,
    spanEvents = null,
    startTime = 1700000000000000000,
    endTime = 1700000001000000000,
  } = options
  return {
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name,
    start_time: startTime,
    end_time: endTime,
    attributes: attributes ?? {},
    scope: { name: SCOPE_NAME, version: '0.1.0' },
    status: { code: 'OK' },
    span_events: spanEvents ?? [],
  }
}

/** Build an LLM inference span with gen_ai.* attributes. */
function makeInferenceSpan(
  options: {
    traceId?: string
    spanId?: string
    userContent?: string
    assistantContent?: string
    toolCalls?: { name: string; arguments?: Record<string, unknown>; id?: string }[] | null
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    userContent = 'Hello',
    assistantContent = 'Hi there',
    toolCalls = null,
  } = options
  const attrs: Record<string, any> = {
    'llm.request.type': 'chat',
    'gen_ai.prompt.0.role': 'user',
    'gen_ai.prompt.0.content': userContent,
    'gen_ai.completion.0.role': 'assistant',
    'gen_ai.completion.0.content': assistantContent,
  }

  if (toolCalls) {
    toolCalls.forEach((tc, i) => {
      attrs[`gen_ai.completion.0.tool_calls.${i}.name`] = tc.name
      attrs[`gen_ai.completion.0.tool_calls.${i}.arguments`] = JSON.stringify(tc.arguments ?? {})
      attrs[`gen_ai.completion.0.tool_calls.${i}.id`] = tc.id ?? `tool-${i}`
    })
  }

  return makeSpan({ traceId, spanId, attributes: attrs })
}

/** Build a tool execution span with traceloop.* attributes. */
function makeToolSpan(
  options: {
    traceId?: string
    spanId?: string
    toolName?: string
    toolInput?: Record<string, unknown> | null
    toolOutput?: string | null
    toolCallId?: string
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    toolName = 'calculator',
    toolInput = null,
    toolOutput = null,
    toolCallId = 'tool-1',
  } = options
  const input = toolInput ?? { expr: '2+2' }
  const output = toolOutput ?? '4'

  const entityInput = JSON.stringify({ inputs: input })
  const entityOutput = JSON.stringify({
    output: {
      kwargs: {
        content: output,
        tool_call_id: toolCallId,
        status: 'success',
      },
    },
  })

  const attrs = {
    'traceloop.span.kind': 'tool',
    'traceloop.entity.name': toolName,
    'traceloop.entity.input': entityInput,
    'traceloop.entity.output': entityOutput,
  }

  return makeSpan({ traceId, spanId, attributes: attrs })
}

/** Build a workflow/agent invocation span. */
function makeWorkflowSpan(
  options: {
    traceId?: string
    spanId?: string
    userQuery?: string
    agentResponse?: string
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    userQuery = 'What is 2+2?',
    agentResponse = 'The answer is 4',
  } = options
  const entityInput = JSON.stringify({ inputs: { messages: [{ kwargs: { content: userQuery, type: 'human' } }] } })
  const entityOutput = JSON.stringify({ outputs: { messages: [{ kwargs: { content: agentResponse, type: 'ai' } }] } })

  const attrs = {
    'traceloop.span.kind': 'workflow',
    'traceloop.entity.input': entityInput,
    'traceloop.entity.output': entityOutput,
  }

  return makeSpan({ traceId, spanId, attributes: attrs })
}

describe('SpanTypeDetection', () => {
  let mapper: LangChainOtelSessionMapper
  beforeEach(() => {
    mapper = new LangChainOtelSessionMapper()
  })

  it('inference_span_detected', () => {
    const span = makeSpan({ attributes: { 'llm.request.type': 'chat' } })
    expect(mapper.isInferenceSpan(span)).toBe(true)
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('tool_span_detected', () => {
    const span = makeSpan({ attributes: { 'traceloop.span.kind': 'tool' } })
    expect(mapper.isInferenceSpan(span)).toBe(false)
    expect(mapper.isToolExecutionSpan(span)).toBe(true)
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('workflow_span_detected', () => {
    const span = makeSpan({ attributes: { 'traceloop.span.kind': 'workflow' } })
    expect(mapper.isInferenceSpan(span)).toBe(false)
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
    expect(mapper.isAgentInvocationSpan(span)).toBe(true)
  })
})

describe('InferenceSpanConversion', () => {
  let mapper: LangChainOtelSessionMapper
  beforeEach(() => {
    mapper = new LangChainOtelSessionMapper()
  })

  it('basic_inference_span', () => {
    const span = makeInferenceSpan({
      userContent: 'What is the weather?',
      assistantContent: "It's sunny today.",
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)

    const inference = session.traces[0]!.spans[0]!
    expect(inference).toBeInstanceOf(InferenceSpan)
    expect(((inference as InferenceSpan).messages[0]!.content[0] as any).text).toBe('What is the weather?')
    expect(((inference as InferenceSpan).messages[1]!.content[0] as any).text).toBe("It's sunny today.")
  })

  it('inference_span_with_tool_calls', () => {
    const span = makeInferenceSpan({
      userContent: 'Calculate 2+2',
      assistantContent: 'Let me calculate that.',
      toolCalls: [{ name: 'calculator', arguments: { expr: '2+2' }, id: 'tc-1' }],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    expect(inference.messages[1]!.content).toHaveLength(2)
    expect((inference.messages[1]!.content[0] as any).text).toBe('Let me calculate that.')
    expect((inference.messages[1]!.content[1] as any).name).toBe('calculator')
    expect((inference.messages[1]!.content[1] as any).toolCallId).toBe('tc-1')
  })
})

describe('ToolExecutionSpanConversion', () => {
  let mapper: LangChainOtelSessionMapper
  beforeEach(() => {
    mapper = new LangChainOtelSessionMapper()
  })

  it('basic_tool_span', () => {
    const span = makeToolSpan({
      toolName: 'calculator',
      toolInput: { expr: '6*7' },
      toolOutput: '42',
      toolCallId: 'tc-1',
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const tool = session.traces[0]!.spans[0] as ToolExecutionSpan
    expect(tool).toBeInstanceOf(ToolExecutionSpan)
    expect(tool.toolCall.name).toBe('calculator')
    expect(tool.toolCall.arguments).toEqual({ expr: '6*7' })
    expect(tool.toolResult.content).toBe('42')
    expect(tool.toolResult.toolCallId).toBe('tc-1')
  })
})

describe('AgentInvocationSpanConversion', () => {
  let mapper: LangChainOtelSessionMapper
  beforeEach(() => {
    mapper = new LangChainOtelSessionMapper()
  })

  it('basic_agent_span', () => {
    const span = makeWorkflowSpan({
      userQuery: 'What is the capital of France?',
      agentResponse: 'The capital of France is Paris.',
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const agent = session.traces[0]!.spans[0] as AgentInvocationSpan
    expect(agent).toBeInstanceOf(AgentInvocationSpan)
    expect(agent.userPrompt).toBe('What is the capital of France?')
    expect(agent.agentResponse).toBe('The capital of France is Paris.')
  })

  it('agent_span_collects_tools', () => {
    const inference = makeInferenceSpan({
      traceId: 't1',
      spanId: 's1',
      userContent: 'Calculate',
      assistantContent: 'OK',
    })
    inference.attributes['llm.request.functions.0.name'] = 'calculator'
    inference.attributes['llm.request.functions.0.description'] = 'A calculator'

    const workflow = makeWorkflowSpan({
      traceId: 't1',
      spanId: 's2',
      userQuery: 'Calculate 2+2',
      agentResponse: '4',
    })

    const session = mapper.mapToSession([inference, workflow], 'sess-1')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    expect(agentSpans[0]!.availableTools).toHaveLength(1)
    expect(agentSpans[0]!.availableTools[0]!.name).toBe('calculator')
  })
})

describe('SessionBuilding', () => {
  let mapper: LangChainOtelSessionMapper
  beforeEach(() => {
    mapper = new LangChainOtelSessionMapper()
  })

  it('empty_spans_list', () => {
    const session = mapper.mapToSession([], 'sess-1')
    expect(session.sessionId).toBe('sess-1')
    expect(session.traces).toEqual([])
  })

  it('multiple_traces', () => {
    const span1 = makeInferenceSpan({ traceId: 't1', spanId: 's1', userContent: 'Q1', assistantContent: 'A1' })
    const span2 = makeInferenceSpan({ traceId: 't2', spanId: 's2', userContent: 'Q2', assistantContent: 'A2' })

    const session = mapper.mapToSession([span1, span2], 'sess-1')

    expect(session.traces).toHaveLength(2)
    const traceIds = new Set(session.traces.map((t) => t.traceId))
    expect(traceIds).toEqual(new Set(['t1', 't2']))
  })

  it('filters_by_scope', () => {
    const langchainSpan = makeInferenceSpan({ userContent: 'Q1', assistantContent: 'A1' })
    const otherSpan = makeSpan({
      spanId: 'other',
      attributes: { 'llm.request.type': 'chat' },
    })
    otherSpan.scope.name = 'other.scope'

    const session = mapper.mapToSession([langchainSpan, otherSpan], 'sess-1')

    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)
  })

  it('full_agent_loop', () => {
    const spans = [
      makeInferenceSpan({
        traceId: 't1',
        spanId: 's1',
        userContent: 'Calculate 6*7',
        assistantContent: 'Let me calculate',
        toolCalls: [{ name: 'calculator', arguments: { expr: '6*7' }, id: 'tc-1' }],
      }),
      makeToolSpan({
        traceId: 't1',
        spanId: 's2',
        toolName: 'calculator',
        toolInput: { expr: '6*7' },
        toolOutput: '42',
        toolCallId: 'tc-1',
      }),
      makeInferenceSpan({
        traceId: 't1',
        spanId: 's3',
        userContent: 'Tool result: 42',
        assistantContent: 'The answer is 42.',
      }),
      makeWorkflowSpan({
        traceId: 't1',
        spanId: 's4',
        userQuery: 'Calculate 6*7',
        agentResponse: 'The answer is 42.',
      }),
    ]

    const session = mapper.mapToSession(spans, 'sess-1')

    expect(session.traces).toHaveLength(1)
    const spanTypes = session.traces[0]!.spans.map((s) => s.constructor.name)
    expect(spanTypes).toContain('InferenceSpan')
    expect(spanTypes).toContain('ToolExecutionSpan')
    expect(spanTypes).toContain('AgentInvocationSpan')
  })
})
