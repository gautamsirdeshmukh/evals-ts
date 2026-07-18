/** Tests for OpenSearchSessionMapper. */

import { beforeEach, describe, expect, it } from 'vitest'
import { OpenSearchSessionMapper, parseTime } from './opensearch-session-mapper.js'
import { AgentInvocationSpan, InferenceSpan, ToolExecutionSpan } from '../types/trace.js'
import { makeAgentSpan, makeChatSpan, makeToolSpan, message, spanRecord } from './opensearch-helpers.js'

describe('SpanConversion', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('invoke_agent_span_creates_agent_invocation', () => {
    const records = [makeAgentSpan({ userPrompt: "What's the weather?", agentResponse: "It's sunny." })]
    const session = mapper.mapToSession(records, 'sess-1')

    expect(session.traces).toHaveLength(1)
    expect(session.traces[0]!.spans).toHaveLength(1)
    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(AgentInvocationSpan)
    expect((span as AgentInvocationSpan).userPrompt).toBe("What's the weather?")
    expect((span as AgentInvocationSpan).agentResponse).toBe("It's sunny.")
  })

  it('chat_span_creates_inference_span', () => {
    const records = [makeChatSpan({ userInput: 'Hello', assistantOutput: 'Hi' })]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(InferenceSpan)
    expect((span as InferenceSpan).messages).toHaveLength(2) // user + assistant
  })

  it('execute_tool_span_creates_tool_execution', () => {
    const records = [makeToolSpan({ toolName: 'get_weather', args: '{"city":"Paris"}', result: 'Sunny' })]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(ToolExecutionSpan)
    expect((span as ToolExecutionSpan).toolCall.name).toBe('get_weather')
    expect((span as ToolExecutionSpan).toolCall.arguments).toEqual({ city: 'Paris' })
    expect((span as ToolExecutionSpan).toolResult.content).toBe('Sunny')
  })

  it('tool_call_arguments_invalid_json_kept_as_empty_dict', () => {
    const records = [makeToolSpan({ args: 'not json' })]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect((span as ToolExecutionSpan).toolCall.arguments).toEqual({})
  })

  it('chat_span_without_messages_is_skipped', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'chat',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    // Trace with no typed spans is filtered out entirely
    expect(session.traces).toHaveLength(0)
  })

  it('invoke_agent_without_messages_is_skipped', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'invoke_agent',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    expect(session.traces).toHaveLength(0)
  })

  it('chat_span_with_tool_role_message', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'chat',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
        input_messages: [message('tool', 'tool output here')],
        output_messages: [message('assistant', 'Got it')],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(InferenceSpan)
    expect((span as InferenceSpan).messages).toHaveLength(2)
  })
})

describe('SessionBuilding', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('empty_records_returns_empty_session', () => {
    const session = mapper.mapToSession([], 'sess-1')
    expect(session.sessionId).toBe('sess-1')
    expect(session.traces).toHaveLength(0)
  })

  it('records_grouped_by_trace_id', () => {
    const records = [makeAgentSpan({ traceId: 't1', spanId: 's1' }), makeAgentSpan({ traceId: 't2', spanId: 's2' })]
    const session = mapper.mapToSession(records, 'sess-1')

    expect(session.traces).toHaveLength(2)
    const traceIds = new Set(session.traces.map((t) => t.traceId))
    expect(traceIds).toEqual(new Set(['t1', 't2']))
  })

  it('spans_sorted_by_start_time', () => {
    const records = [
      makeToolSpan({ spanId: 'late', startTime: '2026-01-01T00:00:02Z' }),
      makeToolSpan({ spanId: 'early', startTime: '2026-01-01T00:00:01Z' }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const spans = session.traces[0]!.spans
    expect(spans[0]!.spanInfo.spanId).toBe('early')
    expect(spans[1]!.spanInfo.spanId).toBe('late')
  })

  it('full_trace_with_all_span_types', () => {
    const records = [
      makeAgentSpan({ spanId: 'agent-1', startTime: '2026-01-01T00:00:00Z' }),
      makeChatSpan({ spanId: 'chat-1', parentSpanId: 'agent-1', startTime: '2026-01-01T00:00:00.1Z' }),
      makeToolSpan({ spanId: 'tool-1', parentSpanId: 'agent-1', startTime: '2026-01-01T00:00:00.5Z' }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const spans = session.traces[0]!.spans
    expect(spans).toHaveLength(3)
    const types = new Set(spans.map((s) => s.constructor.name))
    expect(types).toEqual(new Set(['InferenceSpan', 'ToolExecutionSpan', 'AgentInvocationSpan']))
  })
})

describe('SingleAgentTrace', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('single_agent_with_tools', () => {
    const records = [
      makeAgentSpan({
        spanId: 'agent',
        parentSpanId: '',
        userPrompt: "What's the weather?",
        agentResponse: "It's sunny in Paris.",
      }),
      makeToolSpan({ spanId: 't1', parentSpanId: 'agent', toolName: 'get_weather' }),
      makeToolSpan({ spanId: 't2', parentSpanId: 'agent', toolName: 'get_forecast' }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    expect(session.traces).toHaveLength(1)
    const spans = session.traces[0]!.spans
    expect(spans).toHaveLength(3)

    const agentSpan = spans.find((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)!
    expect(agentSpan.userPrompt).toBe("What's the weather?")
    expect(agentSpan.agentResponse).toBe("It's sunny in Paris.")
    expect(agentSpan.availableTools.map((t) => t.name)).toEqual(['get_forecast', 'get_weather'])
  })

  it('agent_without_tools', () => {
    const records = [makeAgentSpan({ spanId: 'agent', parentSpanId: '' })]
    const session = mapper.mapToSession(records, 'sess-1')

    const agentSpan = session.traces[0]!.spans[0]!
    expect(agentSpan).toBeInstanceOf(AgentInvocationSpan)
    expect((agentSpan as AgentInvocationSpan).availableTools).toEqual([])
  })
})

describe('InferenceSpanMapping', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('chat_with_user_and_assistant', () => {
    const records = [makeChatSpan({ userInput: 'Hello', assistantOutput: 'Hi there' })]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(InferenceSpan)
    const messages = (span as InferenceSpan).messages
    expect(messages).toHaveLength(2)
    expect((messages[0]!.content[0] as any).text).toBe('Hello')
    expect((messages[1]!.content[0] as any).text).toBe('Hi there')
  })

  it('chat_with_only_assistant_output', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'chat',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
        input_messages: [],
        output_messages: [message('assistant', 'Thinking out loud')],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(InferenceSpan)
    expect((span as InferenceSpan).messages).toHaveLength(1)
  })

  it('chat_with_multiple_turns', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'chat',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
        input_messages: [message('user', 'First question'), message('user', 'Follow up')],
        output_messages: [message('assistant', 'First answer'), message('assistant', 'Second answer')],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(InferenceSpan)
    expect((span as InferenceSpan).messages).toHaveLength(4)
  })
})

describe('AgentWithoutMessages', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('agent_with_input_only', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'invoke_agent',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
        input_messages: [message('user', 'Hello')],
        output_messages: [],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(AgentInvocationSpan)
    expect((span as AgentInvocationSpan).userPrompt).toBe('Hello')
    expect((span as AgentInvocationSpan).agentResponse).toBe('')
  })

  it('agent_with_output_only', () => {
    const records = [
      spanRecord({
        trace_id: 't1',
        span_id: 's1',
        operation_name: 'invoke_agent',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-01T00:00:01Z',
        input_messages: [],
        output_messages: [message('assistant', 'Done')],
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const span = session.traces[0]!.spans[0]!
    expect(span).toBeInstanceOf(AgentInvocationSpan)
    expect((span as AgentInvocationSpan).userPrompt).toBe('')
    expect((span as AgentInvocationSpan).agentResponse).toBe('Done')
  })
})

describe('LargeTrace', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('trace_with_many_tool_spans', () => {
    const records = [makeAgentSpan({ spanId: 'agent', parentSpanId: '' })]
    for (let i = 0; i < 100; i += 1) {
      records.push(
        makeToolSpan({
          spanId: `tool-${i}`,
          parentSpanId: 'agent',
          toolName: `tool_${i}`,
          startTime: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`,
        }),
      )
    }
    const session = mapper.mapToSession(records, 'sess-1')

    const spans = session.traces[0]!.spans
    const toolSpans = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(toolSpans).toHaveLength(100)

    const agentSpan = spans.find((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)!
    expect(agentSpan.availableTools).toHaveLength(100)
  })
})

describe('MultiAgentTraces', () => {
  let mapper: OpenSearchSessionMapper
  beforeEach(() => {
    mapper = new OpenSearchSessionMapper()
  })

  it('tool_names_scoped_to_parent_agent', () => {
    const records = [
      // Orchestrator agent
      makeAgentSpan({
        spanId: 'orchestrator',
        parentSpanId: '',
        userPrompt: 'Plan a trip',
        agentResponse: "Here's your plan",
        startTime: '2026-01-01T00:00:00Z',
      }),
      // Weather sub-agent (child of orchestrator)
      makeAgentSpan({
        spanId: 'weather-agent',
        parentSpanId: 'orchestrator',
        userPrompt: 'Get weather',
        agentResponse: 'Sunny',
        startTime: '2026-01-01T00:00:01Z',
      }),
      // Weather tool (child of weather-agent)
      makeToolSpan({
        spanId: 'weather-tool',
        parentSpanId: 'weather-agent',
        toolName: 'get_weather',
        startTime: '2026-01-01T00:00:01.5Z',
      }),
      // Events sub-agent (child of orchestrator)
      makeAgentSpan({
        spanId: 'events-agent',
        parentSpanId: 'orchestrator',
        userPrompt: 'Get events',
        agentResponse: 'Concert tonight',
        startTime: '2026-01-01T00:00:02Z',
      }),
      // Events tool (child of events-agent)
      makeToolSpan({
        spanId: 'events-tool',
        parentSpanId: 'events-agent',
        toolName: 'get_events',
        startTime: '2026-01-01T00:00:02.5Z',
      }),
    ]
    const session = mapper.mapToSession(records, 'sess-1')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(3)

    // Find each agent by span_id
    const byId = new Map(agentSpans.map((s) => [s.spanInfo.spanId, s]))

    // Weather agent should only know about get_weather
    expect(byId.get('weather-agent')!.availableTools.map((t) => t.name)).toEqual(['get_weather'])

    // Events agent should only know about get_events
    expect(byId.get('events-agent')!.availableTools.map((t) => t.name)).toEqual(['get_events'])

    // Orchestrator has no direct tool children
    expect(byId.get('orchestrator')!.availableTools.map((t) => t.name)).toEqual([])
  })
})

describe('ParseTime', () => {
  it('valid_iso_with_z_suffix', () => {
    const dt = parseTime('2026-01-01T00:00:00Z')
    expect(dt.getUTCFullYear()).toBe(2026)
  })

  it('valid_iso_with_offset', () => {
    const dt = parseTime('2026-01-01T00:00:00+00:00')
    expect(dt.getUTCFullYear()).toBe(2026)
  })

  it('empty_string_returns_epoch', () => {
    const dt = parseTime('')
    expect(dt.getUTCFullYear()).toBe(1970)
  })

  it('none_returns_epoch', () => {
    const dt = parseTime(null)
    expect(dt.getUTCFullYear()).toBe(1970)
  })

  it('invalid_string_returns_epoch', () => {
    const dt = parseTime('not-a-date')
    expect(dt.getUTCFullYear()).toBe(1970)
  })
})
