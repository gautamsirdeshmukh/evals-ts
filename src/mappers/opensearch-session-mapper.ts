/** OpenSearch session mapper — converts genai-sdk SpanRecords to Session format. */

import {
  AgentInvocationSpan,
  AssistantMessage,
  InferenceSpan,
  Session,
  SpanInfo,
  TextContent,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  ToolResultContent,
  Trace,
  UserMessage,
  type Span,
} from '../types/trace.js'
import type { SessionMapper } from './session-mapper.js'

/** A message on a genai-sdk SpanRecord. */
export interface OpenSearchMessage {
  role: string
  content: string
}

/** Mimics opensearch_genai_observability_sdk_py.retrieval.SpanRecord. */
export interface OpenSearchSpanRecord {
  trace_id?: string
  span_id?: string
  parent_span_id?: string
  name?: string
  start_time?: string
  end_time?: string
  operation_name?: string
  agent_name?: string
  model?: string
  input_messages?: OpenSearchMessage[]
  output_messages?: OpenSearchMessage[]
  tool_name?: string
  tool_call_arguments?: string
  tool_call_result?: string
  input_tokens?: number
  output_tokens?: number
  raw?: Record<string, unknown>
}

/** Maps genai-sdk SpanRecords (from OpenSearch) to strands-evals Session format. */
export class OpenSearchSessionMapper implements SessionMapper<OpenSearchSpanRecord[]> {
  /** Group SpanRecords by trace_id, convert each group to a Trace. */
  mapToSession(spanRecords: OpenSearchSpanRecord[], sessionId: string): Session {
    const tracesById = new Map<string, OpenSearchSpanRecord[]>()
    for (const record of spanRecords) {
      if (record.trace_id) {
        const list = tracesById.get(record.trace_id) ?? []
        list.push(record)
        tracesById.set(record.trace_id, list)
      }
    }

    const traces: Trace[] = []
    for (const [traceId, records] of tracesById) {
      const trace = this.convertTrace(traceId, records, sessionId)
      if (trace.spans.length > 0) {
        traces.push(trace)
      }
    }

    return new Session({ sessionId, traces })
  }

  /** Convert SpanRecords sharing a trace_id into a Trace with typed spans. */
  private convertTrace(traceId: string, records: OpenSearchSpanRecord[], sessionId: string): Trace {
    const sortedRecords = [...records].sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''))
    const spans: Span[] = []

    for (const record of sortedRecords) {
      const spanInfo = OpenSearchSessionMapper.makeSpanInfo(record, sessionId)

      if (record.operation_name === 'chat') {
        const messages = OpenSearchSessionMapper.buildMessages(record)
        if (messages.length > 0) {
          spans.push(new InferenceSpan({ spanInfo, messages, metadata: {} }))
        }
      } else if (record.operation_name === 'execute_tool') {
        const argumentsValue = OpenSearchSessionMapper.parseJson(record.tool_call_arguments ?? '')
        const toolCall = new ToolCall({
          name: record.tool_name ?? '',
          arguments:
            typeof argumentsValue === 'object' && argumentsValue !== null && !Array.isArray(argumentsValue)
              ? (argumentsValue as Record<string, unknown>)
              : {},
          toolCallId: record.span_id ?? null,
        })
        const toolResult = new ToolResult({
          content: record.tool_call_result || '',
          toolCallId: record.span_id ?? null,
        })
        spans.push(new ToolExecutionSpan({ spanInfo, toolCall, toolResult, metadata: {} }))
      } else if (record.operation_name === 'invoke_agent') {
        const userPrompt = OpenSearchSessionMapper.firstMessageByRole(record.input_messages ?? [], 'user')
        const agentResponse = OpenSearchSessionMapper.lastMessageByRole(record.output_messages ?? [], 'assistant')
        if (userPrompt || agentResponse) {
          // Collect tool names only from direct child spans
          const toolNames = [
            ...new Set(
              sortedRecords
                .filter(
                  (r) => r.operation_name === 'execute_tool' && r.tool_name && r.parent_span_id === record.span_id,
                )
                .map((r) => r.tool_name!),
            ),
          ].sort((a, b) => a.localeCompare(b))
          spans.push(
            new AgentInvocationSpan({
              spanInfo,
              userPrompt: userPrompt || '',
              agentResponse: agentResponse || '',
              availableTools: toolNames.map((n) => new ToolConfig({ name: n })),
              metadata: {},
            }),
          )
        }
      }
    }

    return new Trace({ spans, traceId, sessionId })
  }

  private static makeSpanInfo(record: OpenSearchSpanRecord, sessionId: string): SpanInfo {
    return new SpanInfo({
      traceId: record.trace_id ?? null,
      spanId: record.span_id ?? null,
      sessionId,
      parentSpanId: record.parent_span_id || null,
      startTime: parseTime(record.start_time),
      endTime: parseTime(record.end_time),
    })
  }

  private static buildMessages(record: OpenSearchSpanRecord): (UserMessage | AssistantMessage)[] {
    const messages: (UserMessage | AssistantMessage)[] = []
    for (const msg of record.input_messages ?? []) {
      if (msg.role === 'user') {
        messages.push(new UserMessage({ content: [new TextContent({ text: msg.content })] }))
      } else if (msg.role === 'tool') {
        messages.push(new UserMessage({ content: [new ToolResultContent({ content: msg.content, toolCallId: null })] }))
      }
    }
    for (const msg of record.output_messages ?? []) {
      if (msg.role === 'assistant') {
        messages.push(new AssistantMessage({ content: [new TextContent({ text: msg.content })] }))
      }
    }
    return messages
  }

  private static firstMessageByRole(messages: OpenSearchMessage[], role: string): string | null {
    for (const msg of messages) {
      if (msg.role === role && msg.content) {
        return msg.content
      }
    }
    return null
  }

  private static lastMessageByRole(messages: OpenSearchMessage[], role: string): string | null {
    for (const msg of [...messages].reverse()) {
      if (msg.role === role && msg.content) {
        return msg.content
      }
    }
    return null
  }

  private static parseJson(value: string): Record<string, unknown> | string {
    if (!value) {
      return {}
    }
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }
}

/** Parse ISO timestamp string to Date, defaulting to epoch on failure. */
export function parseTime(value: string | undefined | null): Date {
  if (!value) {
    return new Date(0)
  }
  const dt = new Date(value.replace('Z', '+00:00'))
  if (Number.isNaN(dt.getTime())) {
    return new Date(0)
  }
  return dt
}
