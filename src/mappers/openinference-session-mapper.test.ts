/** Tests for OpenInferenceSessionMapper - OpenInference LangChain trace → Session conversion. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { OpenInferenceSessionMapper } from './index.js'
import {
  AgentInvocationSpan,
  InferenceSpan,
  ToolExecutionSpan,
  ToolResultContent,
  TextContent,
  type Session,
} from '../types/trace.js'

// Path to fixture files
const LIVE_SPANS_FILE = fileURLToPath(new URL('./fixtures/openinference-live-spans.json', import.meta.url))
const ADOT_SPANS_FILE = fileURLToPath(new URL('./fixtures/openinference-adot-spans.json', import.meta.url))

const SCOPE_NAME = 'openinference.instrumentation.langchain'

/** Build a normalized span dict for OpenInference LangChain traces. */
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

/** Build an LLM inference span with openinference attributes. */
function makeLlmSpan(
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
    'openinference.span.kind': 'LLM',
    'llm.input_messages.0.message.role': 'user',
    'llm.input_messages.0.message.content': userContent,
    'llm.output_messages.0.message.role': 'assistant',
    'llm.output_messages.0.message.content': assistantContent,
  }

  if (toolCalls) {
    toolCalls.forEach((tc, i) => {
      attrs[`llm.output_messages.0.message.tool_calls.${i}.tool_call.function.name`] = tc.name
      attrs[`llm.output_messages.0.message.tool_calls.${i}.tool_call.function.arguments`] = JSON.stringify(
        tc.arguments ?? {},
      )
      attrs[`llm.output_messages.0.message.tool_calls.${i}.tool_call.id`] = tc.id ?? `tool-${i}`
    })
  }

  return makeSpan({ traceId, spanId, attributes: attrs })
}

/** Build a tool execution span with openinference attributes. */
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

  const outputValue = JSON.stringify({
    content: output,
    tool_call_id: toolCallId,
    status: 'success',
  })

  const attrs = {
    'openinference.span.kind': 'TOOL',
    'tool.name': toolName,
    'input.value': JSON.stringify(input),
    'output.value': outputValue,
  }

  return makeSpan({ traceId, spanId, name: toolName, attributes: attrs })
}

/** Build a CHAIN span (agent invocation) with openinference attributes. */
function makeChainSpan(
  options: {
    traceId?: string
    spanId?: string
    name?: string
    userQuery?: string
    agentResponse?: string
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    name = 'LangGraph',
    userQuery = 'What is 2+2?',
    agentResponse = 'The answer is 4',
  } = options
  const inputValue = JSON.stringify({ messages: [{ kwargs: { content: userQuery, type: 'human' } }] })
  const outputValue = JSON.stringify({ messages: [{ kwargs: { content: agentResponse, type: 'ai' } }] })

  const attrs = {
    'openinference.span.kind': 'CHAIN',
    'input.value': inputValue,
    'output.value': outputValue,
  }

  return makeSpan({ traceId, spanId, name, attributes: attrs })
}

/**
 * Build an ADOT/CloudWatch span with data in span_events body.
 *
 * All ADOT spans have the same generic name (scope name), no openinference.span.kind,
 * and carry data inside span_events[].body.input/output.messages.
 */
function makeAdotSpan(
  options: {
    traceId?: string
    spanId?: string
    inputMessages?: Record<string, any>[] | null
    outputMessages?: Record<string, any>[] | null
    startTime?: number
    endTime?: number
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    inputMessages = null,
    outputMessages = null,
    startTime = 1700000000000000000,
    endTime = 1700000001000000000,
  } = options
  const body: Record<string, any> = {}
  if (inputMessages !== null) {
    body.input = { messages: inputMessages }
  }
  if (outputMessages !== null) {
    body.output = { messages: outputMessages }
  }

  return {
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: null,
    name: SCOPE_NAME,
    start_time: startTime,
    end_time: endTime,
    attributes: { 'event.name': SCOPE_NAME },
    scope: { name: SCOPE_NAME, version: '' },
    status: { code: 'OK' },
    span_events: [
      {
        event_name: SCOPE_NAME,
        span_id: spanId,
        timestamp: startTime,
        attributes: { 'event.name': SCOPE_NAME },
        body,
      },
    ],
  }
}

function loadLiveSpans(): Record<string, any>[] {
  return JSON.parse(readFileSync(LIVE_SPANS_FILE, 'utf8'))
}

function loadAdotSpans(): Record<string, any>[] {
  return JSON.parse(readFileSync(ADOT_SPANS_FILE, 'utf8'))
}

describe('SpanTypeDetection', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('llm_span_detected', () => {
    const span = makeSpan({ attributes: { 'openinference.span.kind': 'LLM' } })
    expect(mapper.isInferenceSpan(span)).toBe(true)
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
  })

  it('tool_span_detected', () => {
    const span = makeSpan({ attributes: { 'openinference.span.kind': 'TOOL' } })
    expect(mapper.isInferenceSpan(span)).toBe(false)
    expect(mapper.isToolExecutionSpan(span)).toBe(true)
  })

  it('chain_langgraph_span_detected_as_agent', () => {
    const span = makeSpan({ name: 'LangGraph', attributes: { 'openinference.span.kind': 'CHAIN' } })
    expect(mapper.isAgentInvocationSpan(span)).toBe(true)
  })
})

describe('InferenceSpanConversion', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('basic_llm_span', () => {
    const span = makeLlmSpan({ userContent: 'What is the weather?', assistantContent: "It's sunny today." })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)

    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    expect((inference.messages[0]!.content[0] as any).text).toBe('What is the weather?')
    expect((inference.messages[1]!.content[0] as any).text).toBe("It's sunny today.")
  })

  it('llm_span_with_tool_calls', () => {
    const span = makeLlmSpan({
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
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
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
    expect(tool.toolResult.content).toBe('42')
    expect(tool.toolResult.toolCallId).toBe('tc-1')
  })
})

describe('AgentInvocationSpanConversion', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('langgraph_chain_as_agent_span', () => {
    const span = makeChainSpan({
      name: 'LangGraph',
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

  it('only_one_agent_span_per_trace', () => {
    const span1 = makeChainSpan({ traceId: 't1', spanId: 's1', name: 'LangGraph' })
    const span2 = makeChainSpan({ traceId: 't1', spanId: 's2', name: 'LangGraph' })

    const session = mapper.mapToSession([span1, span2], 'sess-1')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
  })

  it('agent_span_collects_tools_from_llm_spans', () => {
    const llmSpan = makeLlmSpan({ traceId: 't1', spanId: 's1', userContent: 'Calculate', assistantContent: 'OK' })
    llmSpan.attributes['llm.tools.0.tool.json_schema'] = JSON.stringify({
      name: 'calculator',
      description: 'A calculator tool',
      input_schema: { type: 'object' },
    })

    const agentSpan = makeChainSpan({
      traceId: 't1',
      spanId: 's2',
      name: 'LangGraph',
      userQuery: 'Calculate 2+2',
      agentResponse: '4',
    })

    const session = mapper.mapToSession([llmSpan, agentSpan], 'sess-1')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    expect(agentSpans[0]!.availableTools).toHaveLength(1)
    expect(agentSpans[0]!.availableTools[0]!.name).toBe('calculator')
  })
})

describe('SessionBuilding', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('empty_spans_list', () => {
    const session = mapper.mapToSession([], 'sess-1')
    expect(session.sessionId).toBe('sess-1')
    expect(session.traces).toEqual([])
  })

  it('multiple_traces', () => {
    const span1 = makeLlmSpan({ traceId: 't1', spanId: 's1', userContent: 'Q1', assistantContent: 'A1' })
    const span2 = makeLlmSpan({ traceId: 't2', spanId: 's2', userContent: 'Q2', assistantContent: 'A2' })

    const session = mapper.mapToSession([span1, span2], 'sess-1')

    expect(session.traces).toHaveLength(2)
    const traceIds = new Set(session.traces.map((t) => t.traceId))
    expect(traceIds).toEqual(new Set(['t1', 't2']))
  })

  it('filters_by_scope', () => {
    const openinferenceSpan = makeLlmSpan({ userContent: 'Q1', assistantContent: 'A1' })
    const otherSpan = makeSpan({ spanId: 'other', attributes: { 'openinference.span.kind': 'LLM' } })
    otherSpan.scope.name = 'other.scope'

    const session = mapper.mapToSession([openinferenceSpan, otherSpan], 'sess-1')

    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)
  })

  it('full_agent_loop', () => {
    const spans = [
      makeLlmSpan({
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
      makeLlmSpan({
        traceId: 't1',
        spanId: 's3',
        userContent: 'Tool result: 42',
        assistantContent: 'The answer is 42.',
      }),
      makeChainSpan({
        traceId: 't1',
        spanId: 's4',
        name: 'LangGraph',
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

describe('InputNormalization', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('grouped_by_trace_id_input', () => {
    const span1 = makeLlmSpan({ traceId: 't1', spanId: 's1', userContent: 'Q1', assistantContent: 'A1' })
    const span2 = makeLlmSpan({ traceId: 't2', spanId: 's2', userContent: 'Q2', assistantContent: 'A2' })

    const groupedData = { t1: [span1], t2: [span2] }

    const session = mapper.mapToSession(groupedData, 'sess-1')

    expect(session.traces).toHaveLength(2)
  })

  it('trace_objects_input', () => {
    const span1 = makeLlmSpan({ traceId: 't1', spanId: 's1', userContent: 'Q1', assistantContent: 'A1' })

    const traceObjects = [{ trace_id: 't1', spans: [span1] }]

    const session = mapper.mapToSession(traceObjects, 'sess-1')

    expect(session.traces).toHaveLength(1)
  })
})

// =========================================================================
// Empty Span Filter Tests
// =========================================================================

describe('EmptySpanFilter', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('empty_text_only_assistant_filtered', () => {
    const span = makeLlmSpan({ userContent: 'Hello', assistantContent: '' })
    const session = mapper.mapToSession([span], 'sess-1')
    // Empty assistant text, no tool calls → filtered out
    expect(session.traces).toEqual([])
  })

  it('empty_text_with_tool_call_preserved', () => {
    // In the ADOT/generations path, the LLM can return empty text with tool calls.
    const span = makeAdotSpan({
      spanId: 'filter-tc',
      inputMessages: [
        {
          content: JSON.stringify({
            messages: [
              [
                { lc: 1, kwargs: { content: 'System.', type: 'system' } },
                { lc: 1, kwargs: { content: 'Calculate 2+2', type: 'human' } },
              ],
            ],
          }),
          role: 'user',
        },
        { content: 'Calculate 2+2', role: 'user' },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            generations: [
              [
                {
                  text: '',
                  type: 'ChatGeneration',
                  message: {
                    lc: 1,
                    kwargs: {
                      content: '',
                      type: 'ai',
                      tool_calls: [{ name: 'calculator', args: { expr: '2+2' }, id: 'tc-1', type: 'tool_call' }],
                    },
                  },
                },
              ],
            ],
            type: 'LLMResult',
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')
    // Has a tool call → NOT filtered by empty span filter
    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)
    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    // Should have empty text + tool call in assistant content
    expect(inference.messages[1]!.content).toHaveLength(2)
  })

  it('nonempty_text_assistant_preserved', () => {
    const span = makeLlmSpan({ userContent: 'Hello', assistantContent: 'Hi there!' })
    const session = mapper.mapToSession([span], 'sess-1')
    expect(session.traces[0]!.spans).toHaveLength(1)
    expect(session.traces[0]!.spans[0]).toBeInstanceOf(InferenceSpan)
  })
})

// =========================================================================
// System Prompt Extraction Tests
// =========================================================================

describe('SystemPromptExtraction', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('system_prompt_at_index_0_user_at_index_1', () => {
    const attrs = {
      'openinference.span.kind': 'LLM',
      'llm.input_messages.0.message.role': 'system',
      'llm.input_messages.0.message.content': 'You are a helpful assistant.',
      'llm.input_messages.1.message.role': 'user',
      'llm.input_messages.1.message.content': "What's the weather?",
      'llm.output_messages.0.message.role': 'assistant',
      'llm.output_messages.0.message.content': "It's sunny.",
    }
    const span = makeSpan({ attributes: attrs })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    // User content should be the actual user message, not the system prompt
    expect((inference.messages[0]!.content[0] as any).text).toBe("What's the weather?")
  })

  it('system_prompt_only_returns_no_span', () => {
    const attrs = {
      'openinference.span.kind': 'LLM',
      'llm.input_messages.0.message.role': 'system',
      'llm.input_messages.0.message.content': 'You are a helpful assistant.',
      'llm.output_messages.0.message.role': 'assistant',
      'llm.output_messages.0.message.content': 'Hello!',
    }
    const span = makeSpan({ attributes: attrs })
    const session = mapper.mapToSession([span], 'sess-1')
    // No user content → no InferenceSpan produced
    expect(session.traces).toEqual([])
  })
})

// =========================================================================
// Python Repr Parsing Tests
// =========================================================================

describe('PythonReprParsing', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('python_repr_tool_input', () => {
    // Real pattern from OpenInference: input.value = "{'city': 'Alaska'}"
    const outputValue = JSON.stringify({
      content: 'Weather in Alaska: Partly cloudy, 65°F',
      tool_call_id: 'toolu_bdrk_123',
      status: 'success',
    })
    const attrs = {
      'openinference.span.kind': 'TOOL',
      'tool.name': 'get_weather',
      'input.value': "{'city': 'Alaska'}", // Python repr, not JSON
      'output.value': outputValue,
    }
    const span = makeSpan({ spanId: 'repr-tool', name: 'get_weather', attributes: attrs })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const toolSpan = session.traces[0]!.spans[0] as ToolExecutionSpan
    expect(toolSpan).toBeInstanceOf(ToolExecutionSpan)
    expect(toolSpan.toolCall.name).toBe('get_weather')
    expect(toolSpan.toolCall.arguments).toEqual({ city: 'Alaska' })
    expect(toolSpan.toolResult.content.includes('Partly cloudy')).toBe(true)
  })
})

// =========================================================================
// Empty Trailing AI Message Tests
// =========================================================================

describe('EmptyTrailingAIMessage', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('empty_trailing_ai_message_skipped', () => {
    // Real pattern: output.value has messages list where last AI message is empty
    const outputValue = JSON.stringify({
      messages: [
        { kwargs: { content: 'The answer is 42.', type: 'ai' } },
        { kwargs: { content: '', type: 'ai' } }, // Empty trailing AI message
      ],
    })
    const inputValue = JSON.stringify({ messages: [{ kwargs: { content: 'Calculate 6*7', type: 'human' } }] })
    const attrs = {
      'openinference.span.kind': 'CHAIN',
      'input.value': inputValue,
      'output.value': outputValue,
    }
    const span = makeSpan({ name: 'LangGraph', spanId: 'trailing-ai', attributes: attrs })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const agent = session.traces[0]!.spans[0] as AgentInvocationSpan
    expect(agent).toBeInstanceOf(AgentInvocationSpan)
    expect(agent.agentResponse).toBe('The answer is 42.')
  })
})

// =========================================================================
// Multi-Agent Dedup Tests
// =========================================================================

describe('MultiAgentDedup', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('two_langgraph_chains_dedup_to_one', () => {
    const span1 = makeChainSpan({
      traceId: 't1',
      spanId: 's1',
      name: 'LangGraph',
      userQuery: 'Q1',
      agentResponse: 'A1',
    })
    const span2 = makeChainSpan({
      traceId: 't1',
      spanId: 's2',
      name: 'LangGraph',
      userQuery: 'Q2',
      agentResponse: 'A2',
    })
    const session = mapper.mapToSession([span1, span2], 'sess-1')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    // Last one (s2) should be kept
    expect(agentSpans[0]!.userPrompt).toBe('Q2')
    expect(agentSpans[0]!.agentResponse).toBe('A2')
  })

  it('single_agent_span_not_deduped', () => {
    const span = makeChainSpan({
      traceId: 't1',
      spanId: 's1',
      name: 'LangGraph',
      userQuery: 'Hello',
      agentResponse: 'Hi',
    })
    const session = mapper.mapToSession([span], 'sess-1')
    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
  })
})

// =========================================================================
// AGENT-Kind Span Rejection Tests
// =========================================================================

describe('AgentKindSpanRejection', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('agent_kind_not_detected_as_agent_invocation', () => {
    // OpenInference mislabels route_to_agent as AGENT instead of TOOL
    const span = makeSpan({
      name: 'route_to_agent',
      attributes: { 'openinference.span.kind': 'AGENT', 'input.value': "{'agent_name': 'research_agent'}" },
    })
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('agent_kind_not_detected_as_tool', () => {
    const span = makeSpan({ name: 'route_to_agent', attributes: { 'openinference.span.kind': 'AGENT' } })
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
  })

  it('agent_kind_not_detected_as_inference', () => {
    const span = makeSpan({ name: 'route_to_agent', attributes: { 'openinference.span.kind': 'AGENT' } })
    expect(mapper.isInferenceSpan(span)).toBe(false)
  })
})

// =========================================================================
// ADOT Path Detection Tests
// =========================================================================

describe('AdotSpanTypeDetection', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('adot_inference_detected_by_generations', () => {
    const span = makeAdotSpan({
      spanId: 'adot-llm',
      inputMessages: [{ content: "What's the weather?", role: 'user' }],
      outputMessages: [
        {
          content: JSON.stringify({
            generations: [
              [
                {
                  text: "It's sunny.",
                  type: 'ChatGeneration',
                  message: { lc: 1, kwargs: { content: "It's sunny.", type: 'ai' } },
                },
              ],
            ],
            type: 'LLMResult',
          }),
          role: 'assistant',
        },
      ],
    })
    expect(mapper.isInferenceSpan(span)).toBe(true)
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('adot_tool_detected_by_type_tool', () => {
    const span = makeAdotSpan({
      spanId: 'adot-tool',
      inputMessages: [{ content: "{'city': 'Alaska'}", role: 'user' }],
      outputMessages: [
        {
          content: JSON.stringify({
            content: 'Weather in Alaska: 65°F',
            type: 'tool',
            name: 'get_weather',
            tool_call_id: 'toolu_123',
            status: 'success',
          }),
          role: 'assistant',
        },
      ],
    })
    expect(mapper.isToolExecutionSpan(span)).toBe(true)
    expect(mapper.isInferenceSpan(span)).toBe(false)
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('adot_tool_call_with_context_skipped', () => {
    const span = makeAdotSpan({
      spanId: 'adot-wrapper',
      inputMessages: [
        {
          content: JSON.stringify({
            __type: 'tool_call_with_context',
            tool_call: { name: 'get_weather', args: { city: 'Alaska' } },
            state: { messages: [], remaining_steps: 9999 },
          }),
          role: 'user',
        },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            messages: [
              {
                content: 'Weather: 65°F',
                type: 'tool',
                name: 'get_weather',
                tool_call_id: 'toolu_123',
                status: 'success',
              },
            ],
          }),
          role: 'assistant',
        },
      ],
    })
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
  })

  it('adot_agent_detected_by_messages_without_remaining_steps', () => {
    const span = makeAdotSpan({
      spanId: 'adot-agent',
      inputMessages: [
        { content: JSON.stringify({ messages: [{ content: "What's the weather?", type: 'human' }] }), role: 'user' },
      ],
      outputMessages: [
        { content: JSON.stringify({ messages: [{ content: "It's sunny.", type: 'ai' }] }), role: 'assistant' },
      ],
    })
    expect(mapper.isAgentInvocationSpan(span)).toBe(true)
  })

  it('adot_intermediate_node_with_remaining_steps_skipped', () => {
    const span = makeAdotSpan({
      spanId: 'adot-intermediate',
      inputMessages: [
        {
          content: JSON.stringify({ messages: [{ content: 'Hello', type: 'human' }], remaining_steps: 9999 }),
          role: 'user',
        },
      ],
      outputMessages: [{ content: JSON.stringify({ messages: [{ content: 'Hi', type: 'ai' }] }), role: 'assistant' }],
    })
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })

  it('adot_end_node_not_matched', () => {
    const span = makeAdotSpan({
      spanId: 'adot-end',
      inputMessages: [
        {
          content: JSON.stringify({ messages: [{ content: 'Hello', type: 'human' }], remaining_steps: 9997 }),
          role: 'user',
        },
      ],
      outputMessages: [{ content: '__end__', role: 'assistant' }],
    })
    expect(mapper.isInferenceSpan(span)).toBe(false)
    expect(mapper.isToolExecutionSpan(span)).toBe(false)
    expect(mapper.isAgentInvocationSpan(span)).toBe(false)
  })
})

// =========================================================================
// ADOT Path Conversion Tests
// =========================================================================

describe('AdotSpanConversion', () => {
  let mapper: OpenInferenceSessionMapper
  beforeEach(() => {
    mapper = new OpenInferenceSessionMapper()
  })

  it('adot_inference_span_conversion', () => {
    const span = makeAdotSpan({
      spanId: 'adot-llm-conv',
      inputMessages: [
        {
          content: JSON.stringify({
            messages: [
              [
                { lc: 1, kwargs: { content: 'You are helpful.', type: 'system' } },
                { lc: 1, kwargs: { content: "What's the weather?", type: 'human', id: 'msg-1' } },
              ],
            ],
          }),
          role: 'user',
        },
        { content: "What's the weather?", role: 'user' },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            generations: [
              [
                {
                  text: "It's sunny today.",
                  type: 'ChatGeneration',
                  message: { lc: 1, kwargs: { content: "It's sunny today.", type: 'ai', tool_calls: [] } },
                },
              ],
            ],
            type: 'LLMResult',
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    expect((inference.messages[1]!.content[0] as any).text).toBe("It's sunny today.")
  })

  it('adot_tool_span_conversion', () => {
    const span = makeAdotSpan({
      spanId: 'adot-tool-conv',
      inputMessages: [{ content: "{'city': 'Alaska'}", role: 'user' }],
      outputMessages: [
        {
          content: JSON.stringify({
            content: 'Weather in Alaska: Partly cloudy, 65°F',
            type: 'tool',
            name: 'get_weather',
            tool_call_id: 'toolu_bdrk_123',
            status: 'success',
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const toolSpan = session.traces[0]!.spans[0] as ToolExecutionSpan
    expect(toolSpan).toBeInstanceOf(ToolExecutionSpan)
    expect(toolSpan.toolCall.name).toBe('get_weather')
    expect(toolSpan.toolCall.arguments).toEqual({ city: 'Alaska' })
    expect(toolSpan.toolResult.content.includes('Partly cloudy')).toBe(true)
    expect(toolSpan.toolResult.toolCallId).toBe('toolu_bdrk_123')
  })

  it('adot_agent_span_conversion', () => {
    const span = makeAdotSpan({
      spanId: 'adot-agent-conv',
      inputMessages: [
        {
          content: JSON.stringify({ messages: [{ content: "What's the weather?", type: 'human', id: 'msg-1' }] }),
          role: 'user',
        },
        { content: "What's the weather?", role: 'user' },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            messages: [
              { content: "What's the weather?", type: 'human' },
              { content: "It's sunny in both cities.", type: 'ai' },
            ],
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const agent = session.traces[0]!.spans[0] as AgentInvocationSpan
    expect(agent).toBeInstanceOf(AgentInvocationSpan)
    expect(agent.userPrompt).toBe("What's the weather?")
    expect(agent.agentResponse).toBe("It's sunny in both cities.")
  })

  it('adot_inference_with_tool_calls', () => {
    const span = makeAdotSpan({
      spanId: 'adot-llm-tc',
      inputMessages: [
        {
          content: JSON.stringify({
            messages: [
              [
                { lc: 1, kwargs: { content: 'System prompt.', type: 'system' } },
                { lc: 1, kwargs: { content: 'Check weather in Alaska', type: 'human' } },
              ],
            ],
          }),
          role: 'user',
        },
        { content: 'Check weather in Alaska', role: 'user' },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            generations: [
              [
                {
                  text: '',
                  type: 'ChatGeneration',
                  message: {
                    lc: 1,
                    kwargs: {
                      content: '',
                      type: 'ai',
                      tool_calls: [{ name: 'get_weather', args: { city: 'Alaska' }, id: 'toolu_1', type: 'tool_call' }],
                    },
                  },
                },
              ],
            ],
            type: 'LLMResult',
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    // Should have empty text + tool call (not filtered because tool call present)
    expect(inference.messages[1]!.content).toHaveLength(2)
    expect((inference.messages[1]!.content[1] as any).name).toBe('get_weather')
  })

  it('adot_structured_user_messages_with_tool_results', () => {
    const span = makeAdotSpan({
      spanId: 'adot-structured',
      inputMessages: [
        {
          content: JSON.stringify({
            messages: [
              [
                { lc: 1, kwargs: { content: 'You are helpful.', type: 'system' } },
                { lc: 1, kwargs: { content: "What's the weather?", type: 'human' } },
                {
                  lc: 1,
                  kwargs: {
                    content: 'Weather in Alaska: 65°F',
                    type: 'tool',
                    name: 'get_weather',
                    tool_call_id: 'toolu_1',
                    status: 'success',
                  },
                },
              ],
            ],
          }),
          role: 'user',
        },
      ],
      outputMessages: [
        {
          content: JSON.stringify({
            generations: [
              [
                {
                  text: 'The weather is 65°F.',
                  type: 'ChatGeneration',
                  message: { lc: 1, kwargs: { content: 'The weather is 65°F.', type: 'ai' } },
                },
              ],
            ],
            type: 'LLMResult',
          }),
          role: 'assistant',
        },
      ],
    })
    const session = mapper.mapToSession([span], 'sess-1')

    expect(session.traces[0]!.spans).toHaveLength(1)
    const inference = session.traces[0]!.spans[0] as InferenceSpan
    expect(inference).toBeInstanceOf(InferenceSpan)
    const userMsg = inference.messages[0]!
    // Should have human text + tool result
    expect(userMsg.content).toHaveLength(2)
    expect((userMsg.content[0] as any).text).toBe("What's the weather?")
    expect(userMsg.content[1]).toBeInstanceOf(ToolResultContent)
    expect((userMsg.content[1] as ToolResultContent).content.includes('65°F')).toBe(true)
  })
})

// =========================================================================
// Integration Tests: Real Fixture Files
// =========================================================================

describe('LiveFixtureIntegration', () => {
  let liveSession: Session
  beforeAll(() => {
    liveSession = new OpenInferenceSessionMapper().mapToSession(loadLiveSpans(), 'live-sess')
  })

  it('session_has_traces', () => {
    expect(liveSession.traces.length).toBeGreaterThanOrEqual(1)
  })

  it('produces_all_span_types', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    const spanTypes = new Set(allSpans.map((s) => s.constructor.name))
    expect(spanTypes.has('InferenceSpan')).toBe(true)
    expect(spanTypes.has('ToolExecutionSpan')).toBe(true)
    expect(spanTypes.has('AgentInvocationSpan')).toBe(true)
  })

  it('inference_spans_have_user_and_assistant', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    const inferenceSpans = allSpans.filter((s): s is InferenceSpan => s instanceof InferenceSpan)
    expect(inferenceSpans.length).toBeGreaterThan(0)
    for (const span of inferenceSpans) {
      expect(span.messages).toHaveLength(2)
      expect(span.messages[0]!.role).toBe('user')
      expect(span.messages[1]!.role).toBe('assistant')
      expect(span.messages[0]!.content.length).toBeGreaterThan(0)
      expect(span.messages[1]!.content.length).toBeGreaterThan(0)
    }
  })

  it('tool_spans_have_name_and_result', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    const toolSpans = allSpans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    // Only finish tool is correctly labeled as TOOL (route_to_agent is mislabeled as AGENT)
    expect(toolSpans.length).toBeGreaterThanOrEqual(1)
    for (const span of toolSpans) {
      expect(span.toolCall.name).toBeTruthy()
      expect(span.toolResult.content).not.toBeNull()
    }
  })

  it('agent_spans_have_prompt_and_response', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    const agentSpans = allSpans.filter((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)
    expect(agentSpans.length).toBeGreaterThanOrEqual(1)
    for (const span of agentSpans) {
      expect(span.userPrompt).toBeTruthy()
      expect(span.agentResponse).toBeTruthy()
    }
  })

  it('agent_kind_spans_not_included', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    const agentSpans = allSpans.filter((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)
    // Agent spans should only come from CHAIN+LangGraph, not AGENT-kind
    for (const span of agentSpans) {
      expect(span.userPrompt).not.toBe("{'agent_name': 'research_agent'}")
    }
  })

  it('one_agent_span_per_trace', () => {
    for (const trace of liveSession.traces) {
      const agentSpans = trace.spans.filter((s) => s instanceof AgentInvocationSpan)
      expect(agentSpans.length).toBeLessThanOrEqual(1)
    }
  })

  it('no_empty_response_inference_spans', () => {
    const allSpans = liveSession.traces.flatMap((t) => t.spans)
    for (const span of allSpans) {
      if (span instanceof InferenceSpan) {
        const assistantContent = span.messages[1]!.content
        // If all content is text, at least one must be non-empty
        const textOnly = assistantContent.every((c) => c instanceof TextContent)
        if (textOnly) {
          expect(assistantContent.some((c) => (c as TextContent).text)).toBe(true)
        }
      }
    }
  })
})

describe('AdotFixtureIntegration', () => {
  let adotSession: Session
  beforeAll(() => {
    adotSession = new OpenInferenceSessionMapper().mapToSession(loadAdotSpans(), 'adot-sess')
  })

  it('session_has_traces', () => {
    expect(adotSession.traces.length).toBeGreaterThanOrEqual(1)
  })

  it('produces_expected_span_types', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    const spanTypes = new Set(allSpans.map((s) => s.constructor.name))
    expect(spanTypes.has('InferenceSpan')).toBe(true)
    // Tool spans should be present (get_weather)
    expect(spanTypes.has('ToolExecutionSpan')).toBe(true)
  })

  it('tool_spans_have_correct_names', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    const toolSpans = allSpans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    const toolNames = new Set(toolSpans.map((s) => s.toolCall.name))
    expect(toolNames.has('get_weather')).toBe(true)
  })

  it('tool_spans_have_python_repr_params', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    const toolSpans = allSpans.filter((s): s is ToolExecutionSpan => s instanceof ToolExecutionSpan)
    // Should have parsed the Python repr dict
    for (const span of toolSpans) {
      expect(typeof span.toolCall.arguments).toBe('object')
      expect(Object.keys(span.toolCall.arguments).length).toBeGreaterThan(0)
    }
  })

  it('inference_spans_have_content', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    const inferenceSpans = allSpans.filter((s): s is InferenceSpan => s instanceof InferenceSpan)
    expect(inferenceSpans.length).toBeGreaterThan(0)
    for (const span of inferenceSpans) {
      expect(span.messages[0]!.content.length).toBeGreaterThan(0)
      expect(span.messages[1]!.content.length).toBeGreaterThan(0)
    }
  })

  it('agent_spans_have_content', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    const agentSpans = allSpans.filter((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)
    expect(agentSpans.length).toBeGreaterThanOrEqual(1)
    for (const span of agentSpans) {
      expect(span.userPrompt).toBeTruthy()
      expect(span.agentResponse).toBeTruthy()
    }
  })

  it('one_agent_span_per_trace', () => {
    for (const trace of adotSession.traces) {
      const agentSpans = trace.spans.filter((s) => s instanceof AgentInvocationSpan)
      expect(agentSpans.length).toBeLessThanOrEqual(1)
    }
  })

  it('intermediate_nodes_filtered', () => {
    // Total spans should be much less than 41 raw input spans
    // Each trace should have: ~2 inference + 2 tool + 1 agent = ~5 max
    for (const trace of adotSession.traces) {
      expect(trace.spans.length).toBeLessThanOrEqual(10)
    }
  })

  it('no_empty_response_inference_spans', () => {
    const allSpans = adotSession.traces.flatMap((t) => t.spans)
    for (const span of allSpans) {
      if (span instanceof InferenceSpan) {
        const assistantContent = span.messages[1]!.content
        const textOnly = assistantContent.every((c) => c instanceof TextContent)
        if (textOnly) {
          expect(assistantContent.some((c) => (c as TextContent).text)).toBe(true)
        }
      }
    }
  })
})
