/** Helpers for building mock genai-sdk SpanRecord objects for OpenSearch tests. */

import type { OpenSearchMessage, OpenSearchSpanRecord } from './opensearch-session-mapper.js'

export type Message = OpenSearchMessage

export function message(role: string, content: string): OpenSearchMessage {
  return { role, content }
}

/** Mimics opensearch_genai_observability_sdk_py.retrieval.SpanRecord, with defaults. */
export function spanRecord(overrides: Partial<OpenSearchSpanRecord> = {}): OpenSearchSpanRecord {
  return {
    trace_id: '',
    span_id: '',
    parent_span_id: '',
    name: '',
    start_time: '',
    end_time: '',
    operation_name: '',
    agent_name: '',
    model: '',
    input_messages: [],
    output_messages: [],
    tool_name: '',
    tool_call_arguments: '',
    tool_call_result: '',
    input_tokens: 0,
    output_tokens: 0,
    raw: {},
    ...overrides,
  }
}

export function makeAgentSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string
    userPrompt?: string
    agentResponse?: string
    startTime?: string
    endTime?: string
  } = {},
): OpenSearchSpanRecord {
  const {
    traceId = 'trace-1',
    spanId = 'agent-1',
    parentSpanId = '',
    userPrompt = 'Hello',
    agentResponse = 'Hi there',
    startTime = '2026-01-01T00:00:00Z',
    endTime = '2026-01-01T00:00:01Z',
  } = options
  return spanRecord({
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name: 'invoke_agent',
    start_time: startTime,
    end_time: endTime,
    operation_name: 'invoke_agent',
    input_messages: [message('user', userPrompt)],
    output_messages: [message('assistant', agentResponse)],
  })
}

export function makeChatSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string
    userInput?: string
    assistantOutput?: string
    startTime?: string
    endTime?: string
  } = {},
): OpenSearchSpanRecord {
  const {
    traceId = 'trace-1',
    spanId = 'chat-1',
    parentSpanId = 'agent-1',
    userInput = 'Hello',
    assistantOutput = 'Hi there',
    startTime = '2026-01-01T00:00:00.1Z',
    endTime = '2026-01-01T00:00:00.5Z',
  } = options
  return spanRecord({
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name: 'chat',
    start_time: startTime,
    end_time: endTime,
    operation_name: 'chat',
    input_messages: [message('user', userInput)],
    output_messages: [message('assistant', assistantOutput)],
  })
}

export function makeToolSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string
    toolName?: string
    args?: string
    result?: string
    startTime?: string
    endTime?: string
  } = {},
): OpenSearchSpanRecord {
  const {
    traceId = 'trace-1',
    spanId = 'tool-1',
    parentSpanId = 'agent-1',
    toolName = 'get_weather',
    args = '{"city": "Paris"}',
    result = 'Sunny, 22C',
    startTime = '2026-01-01T00:00:00.5Z',
    endTime = '2026-01-01T00:00:00.8Z',
  } = options
  return spanRecord({
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name: 'execute_tool',
    start_time: startTime,
    end_time: endTime,
    operation_name: 'execute_tool',
    tool_name: toolName,
    tool_call_arguments: args,
    tool_call_result: result,
  })
}
