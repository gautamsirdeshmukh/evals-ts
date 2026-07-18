/**
 * CloudWatch session mapper - converts normalized CloudWatch spans to Session format.
 *
 * This mapper handles Strands telemetry data that has been normalized by CloudWatchLogsParser.
 * It expects spans in the normalized format with span_events[].body containing input/output messages.
 *
 * @deprecated
 * CloudWatchSessionMapper is deprecated. Use `CloudWatchProvider` with auto-detection
 * (via `detectOtelMapper()`) instead, which automatically selects the correct mapper
 * based on the framework that produced the traces.
 */

import {
  AgentInvocationSpan,
  AssistantMessage,
  InferenceSpan,
  Session,
  SpanInfo,
  TextContent,
  ToolCall,
  ToolCallContent,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  ToolResultContent,
  Trace,
  UserMessage,
  type Span,
} from '../types/trace.js'
import type { NormalizedSpan, SessionMapper } from './session-mapper.js'
import { getBody, joinToolResultContent } from './utils.js'

/**
 * Maps normalized CloudWatch spans to Session format.
 *
 * @deprecated
 * Use `CloudWatchProvider` with auto-detection instead. `CloudWatchProvider`
 * now uses `detectOtelMapper()` to automatically select the correct mapper
 * based on the span `scope.name`, supporting Strands, LangChain, and other
 * frameworks stored in CloudWatch.
 *
 * This mapper handles Strands telemetry data. It expects spans in the normalized
 * format produced by CloudWatchLogsParser:
 * - snake_case field names (trace_id, span_id)
 * - Messages in span_events[].body.input/output.messages
 *
 * For raw CloudWatch logs, use CloudWatchLogsParser first to normalize.
 */
export class CloudWatchSessionMapper implements SessionMapper<NormalizedSpan[]> {
  constructor() {
    // CloudWatchSessionMapper is deprecated. Use CloudWatchProvider with
    // auto-detection (detectOtelMapper) instead, which automatically selects
    // the correct mapper based on the framework that produced the traces.
  }

  /**
   * Map normalized spans to Session format.
   *
   * @param spans - Normalized span dicts from CloudWatchLogsParser
   * @param sessionId - Session identifier
   * @returns Session object ready for evaluation
   */
  mapToSession(spans: NormalizedSpan[], sessionId: string): Session {
    // Group spans by trace_id
    const tracesById = new Map<string, NormalizedSpan[]>()
    for (const span of spans) {
      // Support both normalized (trace_id) and raw (traceId) formats
      const traceId = span.trace_id || span.traceId || ''
      if (traceId) {
        const list = tracesById.get(traceId) ?? []
        list.push(span)
        tracesById.set(traceId, list)
      }
    }

    const traces: Trace[] = []
    for (const [traceId, traceSpans] of tracesById) {
      const trace = this.convertTrace(traceId, traceSpans, sessionId)
      if (trace.spans.length > 0) {
        traces.push(trace)
      }
    }

    return new Session({ sessionId, traces })
  }

  /** Convert spans with the same trace_id into a Trace with typed spans. */
  private convertTrace(traceId: string, spans: NormalizedSpan[], sessionId: string): Trace {
    // Sort by start_time or timestamp
    const sortedSpans = [...spans].sort((a, b) => spanTimeKey(a) - spanTimeKey(b))

    const resultSpans: Span[] = []

    // Collect all tool calls and results
    const allToolCalls = new Map<string, ToolCall>()
    const allToolResults = new Map<string, ToolResult>()

    for (const span of sortedSpans) {
      const body = getBody(span)
      if (!body) {
        continue
      }

      for (const tc of this.extractToolCalls(body)) {
        if (tc.toolCallId) {
          allToolCalls.set(tc.toolCallId, tc)
        }
      }

      for (const tr of this.extractToolResults(body)) {
        if (tr.toolCallId) {
          allToolResults.set(tr.toolCallId, tr)
        }
      }
    }

    // Create InferenceSpans
    for (const span of sortedSpans) {
      const body = getBody(span)
      if (!body) {
        continue
      }

      try {
        const messages = this.bodyToMessages(body)
        if (messages.length > 0) {
          const spanInfo = this.createSpanInfo(span, sessionId)
          resultSpans.push(new InferenceSpan({ spanInfo, messages, metadata: {} }))
        }
      } catch {
        // Failed to create inference span; skip it.
      }
    }

    // Create ToolExecutionSpans
    const seenToolIds = new Set<string>()
    for (const span of sortedSpans) {
      const body = getBody(span)
      if (!body) {
        continue
      }

      for (const tc of this.extractToolCalls(body)) {
        if (tc.toolCallId && !seenToolIds.has(tc.toolCallId)) {
          seenToolIds.add(tc.toolCallId)
          const tr = allToolResults.get(tc.toolCallId) ?? new ToolResult({ content: '', toolCallId: tc.toolCallId })
          const spanInfo = this.createSpanInfo(span, sessionId)
          resultSpans.push(new ToolExecutionSpan({ spanInfo, toolCall: tc, toolResult: tr, metadata: {} }))
        }
      }
    }

    // Create AgentInvocationSpan
    const agentSpan = this.createAgentInvocationSpan(sortedSpans, allToolCalls, sessionId)
    if (agentSpan) {
      resultSpans.push(agentSpan)
    }

    return new Trace({ spans: resultSpans, traceId, sessionId })
  }

  /** Create SpanInfo from span dict. */
  private createSpanInfo(span: NormalizedSpan, sessionId: string): SpanInfo {
    // Handle both normalized and raw field names
    const traceId = span.trace_id || span.traceId || ''
    const spanId = span.span_id || span.spanId || ''
    const parentSpanId = span.parent_span_id ?? span.parentSpanId ?? null

    // Handle timestamps
    const timeValue = span.start_time || span.timeUnixNano || 0
    let ts: Date
    if (typeof timeValue === 'number' && timeValue > 0) {
      ts = new Date(timeValue / 1e6)
    } else {
      ts = new Date()
    }

    return new SpanInfo({
      traceId,
      spanId,
      sessionId,
      parentSpanId,
      startTime: ts,
      endTime: ts,
    })
  }

  /** Create AgentInvocationSpan from first user prompt and last agent response. */
  private createAgentInvocationSpan(
    spans: NormalizedSpan[],
    toolCalls: Map<string, ToolCall>,
    sessionId: string,
  ): AgentInvocationSpan | null {
    let userPrompt: string | null = null
    for (const span of spans) {
      const body = getBody(span)
      if (body) {
        const prompt = this.extractUserPrompt(body)
        if (prompt) {
          userPrompt = prompt
          break
        }
      }
    }

    if (!userPrompt) {
      return null
    }

    let agentResponse: string | null = null
    let bestSpan: NormalizedSpan | null = null
    for (const span of [...spans].reverse()) {
      const body = getBody(span)
      if (body) {
        const response = this.extractAgentResponse(body)
        if (response) {
          agentResponse = response
          bestSpan = span
          break
        }
      }
    }

    if (!agentResponse || !bestSpan) {
      return null
    }

    const toolNames = [...new Set([...toolCalls.values()].map((tc) => tc.name))].sort((a, b) => a.localeCompare(b))
    const availableTools = toolNames.map((name) => new ToolConfig({ name }))
    const spanInfo = this.createSpanInfo(bestSpan, sessionId)

    return new AgentInvocationSpan({
      spanInfo,
      userPrompt,
      agentResponse,
      availableTools,
      metadata: {},
    })
  }

  // --- Body-based content extraction ---

  /** Parse double-encoded message content into a list of content blocks. */
  private parseMessageContent(raw: unknown): Record<string, any>[] | null {
    if (typeof raw !== 'string') {
      return null
    }
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /** Extract the raw content field from a message. */
  private extractContentField(content: unknown): string | null {
    if (typeof content !== 'object' || content === null) {
      return null
    }
    const value = content as Record<string, any>
    return value.content || value.message || null
  }

  /** Extract text from a content field, handling double-encoded JSON strings. */
  private extractTextFromContent(content: unknown): string | null {
    const raw = this.extractContentField(content)
    if (!raw) {
      return null
    }

    const parsed = this.parseMessageContent(raw)
    if (parsed) {
      const texts = parsed
        .filter((item) => typeof item === 'object' && item !== null && 'text' in item)
        .map((item) => item.text as string)
      return texts.length > 0 ? texts.join(' ') : null
    }

    return typeof raw === 'string' ? raw : null
  }

  /** Extract text from a specific message type and role. */
  private extractMessageText(body: Record<string, any>, messageType: string, role: string): string | null {
    const messages = body[messageType]?.messages ?? []
    for (const msg of messages) {
      if (msg.role === role) {
        const text = this.extractTextFromContent(msg.content ?? {})
        if (text) {
          return text
        }
      }
    }
    return null
  }

  /** Extract user prompt text from body.input.messages. */
  private extractUserPrompt(body: Record<string, any>): string | null {
    return this.extractMessageText(body, 'input', 'user')
  }

  /** Extract assistant text response from body.output.messages. */
  private extractAgentResponse(body: Record<string, any>): string | null {
    return this.extractMessageText(body, 'output', 'assistant')
  }

  /** Extract tool calls from body.output.messages. */
  private extractToolCalls(body: Record<string, any>): ToolCall[] {
    const toolCalls: ToolCall[] = []

    for (const msg of body.output?.messages ?? []) {
      if (msg.role !== 'assistant') {
        continue
      }

      const raw = this.extractContentField(msg.content ?? {})
      const parsed = raw ? this.parseMessageContent(raw) : null
      if (!parsed) {
        continue
      }

      for (const item of parsed) {
        if (typeof item === 'object' && item !== null && 'toolUse' in item) {
          const tu = item.toolUse
          toolCalls.push(
            new ToolCall({
              name: tu.name ?? '',
              arguments: tu.input ?? {},
              toolCallId: tu.toolUseId ?? null,
            }),
          )
        }
      }
    }

    return toolCalls
  }

  /** Extract tool results from body.input.messages. */
  private extractToolResults(body: Record<string, any>): ToolResult[] {
    const toolResults: ToolResult[] = []

    for (const msg of body.input?.messages ?? []) {
      const raw = this.extractContentField(msg.content ?? {})
      const parsed = raw ? this.parseMessageContent(raw) : null
      if (!parsed) {
        continue
      }

      for (const item of parsed) {
        if (typeof item === 'object' && item !== null && 'toolResult' in item) {
          const trData = item.toolResult
          const resultText = this.extractToolResultText(trData.content)
          toolResults.push(
            new ToolResult({
              content: resultText,
              error: trData.error ?? null,
              toolCallId: trData.toolUseId ?? null,
            }),
          )
        }
      }
    }

    return toolResults
  }

  /** Extract text from tool result content. */
  private extractToolResultText(content: unknown): string {
    return joinToolResultContent(content)
  }

  // --- Body-to-messages conversion ---

  /** Convert body into a list of typed messages for InferenceSpan. */
  private bodyToMessages(body: Record<string, any>): (UserMessage | AssistantMessage)[] {
    const messages: (UserMessage | AssistantMessage)[] = []

    // Process input messages
    for (const msg of body.input?.messages ?? []) {
      const role = msg.role ?? ''
      const raw = this.extractContentField(msg.content ?? {})
      const parsed = raw ? this.parseMessageContent(raw) : null
      if (!parsed) {
        continue
      }

      if (role === 'user') {
        const userContent = CloudWatchSessionMapper.processUserMessage(parsed)
        if (userContent.length > 0) {
          messages.push(new UserMessage({ content: userContent }))
        }
      } else if (role === 'tool') {
        const toolContent = this.processToolResults(parsed)
        if (toolContent.length > 0) {
          messages.push(new UserMessage({ content: toolContent }))
        }
      }
    }

    // Process output messages
    for (const msg of body.output?.messages ?? []) {
      if (msg.role !== 'assistant') {
        continue
      }

      const raw = this.extractContentField(msg.content ?? {})
      const parsed = raw ? this.parseMessageContent(raw) : null
      if (!parsed) {
        continue
      }

      const assistantContent = CloudWatchSessionMapper.processAssistantContent(parsed)
      if (assistantContent.length > 0) {
        messages.push(new AssistantMessage({ content: assistantContent }))
      }
    }

    return messages
  }

  // --- Content parsing helpers (Bedrock Converse format) ---

  private static processUserMessage(contentList: Record<string, any>[]): (TextContent | ToolResultContent)[] {
    return contentList.filter((item) => 'text' in item).map((item) => new TextContent({ text: item.text as string }))
  }

  private static processAssistantContent(contentList: Record<string, any>[]): (TextContent | ToolCallContent)[] {
    const result: (TextContent | ToolCallContent)[] = []
    for (const item of contentList) {
      if ('text' in item) {
        result.push(new TextContent({ text: item.text as string }))
      } else if ('toolUse' in item) {
        const toolUse = item.toolUse
        result.push(
          new ToolCallContent({
            name: toolUse.name,
            arguments: toolUse.input ?? {},
            toolCallId: toolUse.toolUseId ?? null,
          }),
        )
      }
    }
    return result
  }

  private processToolResults(contentList: Record<string, any>[]): (TextContent | ToolResultContent)[] {
    const result: (TextContent | ToolResultContent)[] = []
    for (const item of contentList) {
      if (!('toolResult' in item)) {
        continue
      }
      const toolResult = item.toolResult
      const resultText = this.extractToolResultText(toolResult.content)
      result.push(
        new ToolResultContent({
          content: resultText,
          error: toolResult.error ?? null,
          toolCallId: toolResult.toolUseId ?? null,
        }),
      )
    }
    return result
  }
}

function spanTimeKey(span: NormalizedSpan): number {
  const value = span.start_time || span.timeUnixNano || 0
  return typeof value === 'number' ? value : Number(value) || 0
}
