/**
 * Tests for StrandsInMemorySessionMapper - OTEL in-memory ReadableSpan → Session conversion.
 *
 * Python builds real `opentelemetry.sdk.trace.ReadableSpan` objects. Here we build
 * plain `ReadableSpanLike` objects with the same fields the mapper reads: integer
 * trace/span IDs (rendered to hex), nanosecond start/end times, attributes, and
 * a list of {name, attributes} events.
 */

import { expect, it } from 'vitest'
import { GenAIConventionVersion, StrandsInMemorySessionMapper, type ReadableSpanLike } from './index.js'
import { AgentInvocationSpan, InferenceSpan, ToolExecutionSpan } from '../types/trace.js'

interface EventInput {
  name: string
  attributes: Record<string, any>
}

/** Build a ReadableSpanLike, mirroring the Python `make_span(...)` fixture. */
function makeSpan(
  traceId: number,
  spanId: number,
  parentId: number | null,
  operation: string,
  attributes: Record<string, any>,
  events: EventInput[],
): ReadableSpanLike {
  return {
    name: operation,
    context: { trace_id: traceId, span_id: spanId },
    parent: parentId ? { span_id: parentId } : null,
    attributes,
    events,
    start_time: 1700000000000000000,
    end_time: 1700000001000000000,
  }
}

it('inference_span', () => {
  const span = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.user.message', attributes: { content: '[{"text": "hello"}]' } },
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "hi"}]' } },
  ])

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')

  const inference = session.traces[0]!.spans[0]!
  expect(inference).toBeInstanceOf(InferenceSpan)
  expect(((inference as InferenceSpan).messages[0]!.content[0] as any).text).toBe('hello')
  expect(((inference as InferenceSpan).messages[1]!.content[0] as any).text).toBe('hi')
})

it('agent_span', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    null,
    'invoke_agent',
    { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.tools': '["calc"]' },
    [
      { name: 'gen_ai.user.message', attributes: { content: '[{"text": "2+2"}]' } },
      { name: 'gen_ai.choice', attributes: { message: '4' } },
    ],
  )

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')

  const agent = session.traces[0]!.spans[0]!
  expect(agent).toBeInstanceOf(AgentInvocationSpan)
  expect((agent as AgentInvocationSpan).userPrompt).toBe('2+2')
  expect((agent as AgentInvocationSpan).agentResponse).toBe('4')
  expect((agent as AgentInvocationSpan).availableTools[0]!.name).toBe('calc')
})

it('tool_span', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'execute_tool',
    {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'calc',
      'gen_ai.tool.call.id': 't1',
      'tool.status': 'success',
    },
    [
      { name: 'gen_ai.tool.message', attributes: { content: '{"expr": "2+2"}' } },
      { name: 'gen_ai.choice', attributes: { message: '[{"text": "4"}]' } },
    ],
  )

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')

  const tool = session.traces[0]!.spans[0]!
  expect(tool).toBeInstanceOf(ToolExecutionSpan)
  expect((tool as ToolExecutionSpan).toolCall.name).toBe('calc')
  expect((tool as ToolExecutionSpan).toolResult.content).toBe('4')
})

it('tool_use_in_message', () => {
  const span = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.user.message', attributes: { content: '[{"text": "calc"}]' } },
    {
      name: 'gen_ai.choice',
      attributes: { message: '[{"toolUse": {"toolUseId": "t1", "name": "calc", "input": {"x": 1}}}]' },
    },
  ])

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')

  const msg = (session.traces[0]!.spans[0] as InferenceSpan).messages[1]!
  expect((msg.content[0] as any).name).toBe('calc')
  expect((msg.content[0] as any).toolCallId).toBe('t1')
})

it('multiple_traces', () => {
  const s1 = makeSpan(0xaaa, 0xb1, 0xc1, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "a"}]' } },
  ])
  const s2 = makeSpan(0xbbb, 0xb2, 0xc2, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "b"}]' } },
  ])

  const session = new StrandsInMemorySessionMapper().mapToSession([s1, s2], 'sid')

  expect(session.traces).toHaveLength(2)
})

// Tests for convention version auto-detection

it('auto_detect_legacy_convention', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.system': 'strands-agents' },
    [
      { name: 'gen_ai.user.message', attributes: { content: '[{"text": "hello"}]' } },
      { name: 'gen_ai.choice', attributes: { message: '[{"text": "hi"}]' } },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  // Verify auto-detection worked
  expect(mapper.conventionVersion).toBe(GenAIConventionVersion.Legacy)

  // Verify message extraction worked
  const inference = session.traces[0]!.spans[0]!
  expect(inference).toBeInstanceOf(InferenceSpan)
  expect(((inference as InferenceSpan).messages[0]!.content[0] as any).text).toBe('hello')
  expect(((inference as InferenceSpan).messages[1]!.content[0] as any).text).toBe('hi')
})

it('auto_detect_latest_convention', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'strands-agents' },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages': '[{"role": "user", "parts": [{"type": "text", "content": "hello"}]}]',
          'gen_ai.output.messages':
            '[{"role": "assistant", "parts": [{"type": "text", "content": "hi"}], "finish_reason": "stop"}]',
        },
      },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  // Verify auto-detection worked
  expect(mapper.conventionVersion).toBe(GenAIConventionVersion.LatestExperimental)

  // Verify message extraction worked
  const inference = session.traces[0]!.spans[0]!
  expect(inference).toBeInstanceOf(InferenceSpan)
  expect(((inference as InferenceSpan).messages[0]!.content[0] as any).text).toBe('hello')
  expect(((inference as InferenceSpan).messages[1]!.content[0] as any).text).toBe('hi')
})

it('latest_convention_with_tool_call', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'strands-agents' },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages': '[{"role": "user", "parts": [{"type": "text", "content": "calculate 2+2"}]}]',
          'gen_ai.output.messages':
            '[{"role": "assistant", "parts": [' +
            '{"type": "text", "content": "Let me calculate"},' +
            '{"type": "tool_call", "name": "calc", "id": "t1", "arguments": {"expr": "2+2"}}' +
            '], "finish_reason": "tool_use"}]',
        },
      },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  const inference = session.traces[0]!.spans[0] as InferenceSpan
  expect(inference).toBeInstanceOf(InferenceSpan)

  // Check user message
  expect((inference.messages[0]!.content[0] as any).text).toBe('calculate 2+2')

  // Check assistant message with tool call
  expect((inference.messages[1]!.content[0] as any).text).toBe('Let me calculate')
  expect((inference.messages[1]!.content[1] as any).name).toBe('calc')
  expect((inference.messages[1]!.content[1] as any).toolCallId).toBe('t1')
  expect((inference.messages[1]!.content[1] as any).arguments).toEqual({ expr: '2+2' })
})

it('latest_convention_with_tool_result', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'strands-agents' },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages':
            '[{"role": "user", "parts": [{"type": "tool_call_response", "id": "t1", "response": [{"text": "4"}]}]}]',
          'gen_ai.output.messages':
            '[{"role": "assistant", "parts": [{"type": "text", "content": "The answer is 4"}], "finish_reason": "stop"}]',
        },
      },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  const inference = session.traces[0]!.spans[0] as InferenceSpan

  // Check tool result in user message
  expect((inference.messages[0]!.content[0] as any).content).toBe('4')
  expect((inference.messages[0]!.content[0] as any).toolCallId).toBe('t1')

  // Check assistant response
  expect((inference.messages[1]!.content[0] as any).text).toBe('The answer is 4')
})

it('latest_convention_tool_execution_span', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'execute_tool',
    {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.provider.name': 'strands-agents',
      'gen_ai.tool.name': 'calc',
      'gen_ai.tool.call.id': 't1',
      'gen_ai.tool.status': 'success',
    },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages':
            '[{"role": "tool", "parts": [{"type": "tool_call", "name": "calc", "id": "t1", "arguments": {"expr": "2+2"}}]}]',
        },
      },
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.output.messages':
            '[{"role": "tool", "parts": [{"type": "tool_call_response", "id": "t1", "response": [{"text": "4"}]}], "finish_reason": "stop"}]',
        },
      },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  const tool = session.traces[0]!.spans[0] as ToolExecutionSpan
  expect(tool).toBeInstanceOf(ToolExecutionSpan)
  expect(tool.toolCall.name).toBe('calc')
  expect(tool.toolCall.arguments).toEqual({ expr: '2+2' })
  expect(tool.toolResult.content).toBe('4')
  expect(tool.toolResult.toolCallId).toBe('t1')
})

it('latest_convention_agent_invocation_span', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    null,
    'invoke_agent',
    {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.provider.name': 'strands-agents',
      'gen_ai.agent.tools': '["calc", "search"]',
    },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages': '[{"role": "user", "parts": [{"type": "text", "content": "What is 2+2?"}]}]',
        },
      },
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.output.messages':
            '[{"role": "assistant", "parts": [{"type": "text", "content": "The answer is 4"}], "finish_reason": "stop"}]',
        },
      },
    ],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'sid')

  const agent = session.traces[0]!.spans[0] as AgentInvocationSpan
  expect(agent).toBeInstanceOf(AgentInvocationSpan)
  expect(agent.userPrompt).toBe('What is 2+2?')
  expect(agent.agentResponse).toBe('The answer is 4')
  expect(agent.availableTools).toHaveLength(2)
  expect(agent.availableTools[0]!.name).toBe('calc')
  expect(agent.availableTools[1]!.name).toBe('search')
})

it('convention_detection_defaults_to_legacy_when_no_markers', () => {
  const span = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "response"}]' } },
  ])

  const mapper = new StrandsInMemorySessionMapper()
  mapper.mapToSession([span], 'sid')

  // Should default to legacy
  expect(mapper.conventionVersion).toBe(GenAIConventionVersion.Legacy)
})

// Tests for session_id filtering

it('session_id_filtering_with_matching_session_id', () => {
  const span1 = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'session.id': 'session-123' },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response1"}]' } }],
  )
  const span2 = makeSpan(
    0xaaa,
    0xddd,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'session.id': 'session-456' },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response2"}]' } }],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span1, span2], 'session-123')

  // Should only include span1 with matching session_id
  expect(session.traces).toHaveLength(1)
  expect(session.traces[0]!.spans).toHaveLength(1)
  expect(((session.traces[0]!.spans[0] as InferenceSpan).messages[0]!.content[0] as any).text).toBe('response1')
})

it('session_id_filtering_with_gen_ai_conversation_id', () => {
  const span1 = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.conversation.id': 'conv-123' },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response1"}]' } }],
  )
  const span2 = makeSpan(
    0xaaa,
    0xddd,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.conversation.id': 'conv-456' },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response2"}]' } }],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span1, span2], 'conv-123')

  // Should only include span1 with matching gen_ai.conversation.id
  expect(session.traces).toHaveLength(1)
  expect(session.traces[0]!.spans).toHaveLength(1)
  expect(((session.traces[0]!.spans[0] as InferenceSpan).messages[0]!.content[0] as any).text).toBe('response1')
})

it('session_id_filtering_no_session_ids_includes_all', () => {
  const span1 = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "response1"}]' } },
  ])
  const span2 = makeSpan(0xbbb, 0xddd, 0xeee, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "response2"}]' } },
  ])

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span1, span2], 'any-session-id')

  // Should include all spans since none have session IDs
  expect(session.traces).toHaveLength(2)
})

it('session_id_filtering_mixed_with_and_without_session_id', () => {
  const span1 = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'session.id': 'session-123' },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response1"}]' } }],
  )
  const span2 = makeSpan(0xaaa, 0xddd, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "response2"}]' } },
  ])

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span1, span2], 'session-123')

  // Should only include span1 since span2 has no session ID and at least one span has a session ID
  expect(session.traces).toHaveLength(1)
  expect(session.traces[0]!.spans).toHaveLength(1)
  expect(((session.traces[0]!.spans[0] as InferenceSpan).messages[0]!.content[0] as any).text).toBe('response1')
})

it('session_id_filtering_gen_ai_conversation_id_takes_precedence', () => {
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': 'conv-123',
      'session.id': 'session-456', // This should be ignored
    },
    [{ name: 'gen_ai.choice', attributes: { message: '[{"text": "response"}]' } }],
  )

  const mapper = new StrandsInMemorySessionMapper()
  const session = mapper.mapToSession([span], 'conv-123')

  // Should match on gen_ai.conversation.id
  expect(session.traces).toHaveLength(1)
  expect(session.traces[0]!.spans).toHaveLength(1)

  // Should NOT match on session.id when gen_ai.conversation.id is present
  const session2 = mapper.mapToSession([span], 'session-456')
  expect(session2.traces).toHaveLength(0)
})

// --- Regression tests: multi-part toolResult.content ---

it('legacy_process_tool_results_multi_text', () => {
  const payload = JSON.stringify([
    {
      toolResult: {
        toolUseId: 'tr1',
        content: [{ text: 'first' }, { text: 'second' }],
      },
    },
  ])
  const span = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.tool.message', attributes: { content: payload } },
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "ok"}]' } },
  ])

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')
  const toolMsg = (session.traces[0]!.spans[0] as InferenceSpan).messages[0]!
  expect((toolMsg.content[0] as any).content).toBe('first\nsecond')
})

it('legacy_process_tool_results_text_and_json', () => {
  const payload = JSON.stringify([
    {
      toolResult: {
        toolUseId: 'tr2',
        content: [{ text: 'label:' }, { json: { value: 42 } }],
      },
    },
  ])
  const span = makeSpan(0xaaa, 0xbbb, 0xccc, 'chat', { 'gen_ai.operation.name': 'chat' }, [
    { name: 'gen_ai.tool.message', attributes: { content: payload } },
    { name: 'gen_ai.choice', attributes: { message: '[{"text": "ok"}]' } },
  ])

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')
  const toolMsg = (session.traces[0]!.spans[0] as InferenceSpan).messages[0]!
  // Python: 'label:\n{"value": 42}'; JS compact JSON.
  expect((toolMsg.content[0] as any).content).toBe('label:\n{"value":42}')
})

it('latest_convention_inference_multi_text_tool_result', () => {
  const inputMsg = JSON.stringify([
    {
      role: 'user',
      parts: [
        {
          type: 'tool_call_response',
          id: 't1',
          response: [{ text: 'alpha' }, { text: 'beta' }],
        },
      ],
    },
  ])
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'chat',
    { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'strands-agents' },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: {
          'gen_ai.input.messages': inputMsg,
          'gen_ai.output.messages': '[{"role": "assistant", "parts": [{"type": "text", "content": "done"}]}]',
        },
      },
    ],
  )

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')
  const inference = session.traces[0]!.spans[0] as InferenceSpan
  expect((inference.messages[0]!.content[0] as any).content).toBe('alpha\nbeta')
})

it('latest_convention_tool_execution_multi_text', () => {
  const outputMsg = JSON.stringify([
    {
      role: 'tool',
      parts: [
        {
          type: 'tool_call_response',
          id: 't1',
          response: [{ text: 'part1' }, { text: 'part2' }],
        },
      ],
    },
  ])
  const span = makeSpan(
    0xaaa,
    0xbbb,
    0xccc,
    'execute_tool',
    {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.provider.name': 'strands-agents',
      'gen_ai.tool.name': 'search',
      'gen_ai.tool.call.id': 't1',
      'gen_ai.tool.status': 'success',
    },
    [
      {
        name: 'gen_ai.client.inference.operation.details',
        attributes: { 'gen_ai.output.messages': outputMsg },
      },
    ],
  )

  const session = new StrandsInMemorySessionMapper().mapToSession([span], 'sid')
  const tool = session.traces[0]!.spans[0] as ToolExecutionSpan
  expect(tool).toBeInstanceOf(ToolExecutionSpan)
  expect(tool.toolResult.content).toBe('part1\npart2')
})
