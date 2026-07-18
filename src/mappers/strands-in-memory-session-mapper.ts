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
import type { SessionMapper } from './session-mapper.js'
import { joinToolResultContent } from './utils.js'

/**
 * Minimal view of an OpenTelemetry ReadableSpan (or the InMemorySpanExporter's
 * finished spans) consumed by {@link StrandsInMemorySessionMapper}.
 *
 * Note: TypeScript's OTEL SDK exposes span context via `spanContext()` and times
 * as `HrTime` ([seconds, nanos]) rather than Python's `span.context.trace_id`
 * ints and nanosecond `start_time`. This mapper reads whichever shape is present,
 * so both real OTEL ReadableSpans and Python-parity fixtures work identically.
 */
export interface ReadableSpanLike {
  name?: string
  attributes?: Record<string, any> | null
  events?: { name: string; attributes?: Record<string, any> | null; time?: unknown; timestamp?: unknown }[]
  spanContext?: () => { traceId?: unknown; spanId?: unknown }
  context?: { trace_id?: unknown; span_id?: unknown; traceId?: unknown; spanId?: unknown }
  parentSpanContext?: { spanId?: unknown; span_id?: unknown } | null
  parent?: { spanId?: unknown; span_id?: unknown } | null
  startTime?: unknown
  endTime?: unknown
  start_time?: unknown
  end_time?: unknown
}

/** Normalize a tool_call_response value to a plain string. */
function responseToText(response: unknown): string {
  if (Array.isArray(response)) {
    return joinToolResultContent(response)
  }
  return typeof response === 'string' ? response : ''
}

/**
 * GenAI semantic convention versions following OTEL_SEMCONV_STABILITY_OPT_IN.
 *
 * This enum aligns with OpenTelemetry's semantic convention stability options
 * as defined in OTEL_SEMCONV_STABILITY_OPT_IN environment variable.
 *
 * - Legacy: Use legacy conventions (v1.36.0 or prior) with gen_ai.system attribute
 *   and separate message events (gen_ai.user.message, gen_ai.choice, etc.)
 * - LatestExperimental: Use latest experimental conventions (v1.37+) with
 *   gen_ai.provider.name attribute and unified gen_ai.client.inference.operation.details events.
 *   Corresponds to OTEL's "gen_ai_latest_experimental" stability option.
 */
export enum GenAIConventionVersion {
  Legacy = 'legacy',
  LatestExperimental = 'gen_ai_latest_experimental',
}

/**
 * Maps OpenTelemetry in-memory spans to Session format for evaluation.
 *
 * Supports both legacy and latest GenAI semantic conventions:
 * - Latest (v1.37+): gen_ai.provider.name with unified gen_ai.client.inference.operation.details events
 * - Legacy: gen_ai.system with separate message events (gen_ai.user.message, gen_ai.choice, etc.)
 *
 * The mapper automatically detects the convention version. Default to Legacy.
 */
export class StrandsInMemorySessionMapper implements SessionMapper<ReadableSpanLike[]> {
  // Exposed (protected in spirit) for tests, matching Python's `_convention_version`.
  conventionVersion: GenAIConventionVersion = GenAIConventionVersion.Legacy

  mapToSession(data: ReadableSpanLike[], sessionId: string): Session {
    if (data.length > 0) {
      this.conventionVersion = this.detectConventionVersion(data[0]!)
    }

    // Check if any spans have session.id or gen_ai.conversation.id attribute
    const anySpanHasSessionId = data.some(
      (span) => span.attributes && ('session.id' in span.attributes || 'gen_ai.conversation.id' in span.attributes),
    )

    // Build traces: if no spans have session IDs, include all; otherwise filter by matching session_id
    const tracesById = new Map<string, ReadableSpanLike[]>()
    for (const span of data) {
      let shouldInclude = false

      if (!anySpanHasSessionId) {
        // If no spans have session IDs, include all spans
        shouldInclude = true
      } else if (span.attributes) {
        // Check if this span's session ID matches
        let spanSessionId: string | null = null
        // Check for gen_ai.conversation.id first
        if ('gen_ai.conversation.id' in span.attributes) {
          spanSessionId = String(span.attributes['gen_ai.conversation.id'])
        } else if ('session.id' in span.attributes) {
          // Then check for session.id
          spanSessionId = String(span.attributes['session.id'])
        }

        // Include if session ID matches the provided session_id
        shouldInclude = spanSessionId === sessionId
      }

      if (shouldInclude) {
        const traceIdExtracted = extractTraceId(span)
        const list = tracesById.get(traceIdExtracted) ?? []
        list.push(span)
        tracesById.set(traceIdExtracted, list)
      }
    }

    const traces: Trace[] = []
    for (const [traceIdExtracted, spans] of tracesById) {
      const trace = this.convertTrace(traceIdExtracted, spans, sessionId)
      if (trace.spans.length > 0) {
        traces.push(trace)
      }
    }

    return new Session({ traces, sessionId })
  }

  /**
   * Detect which GenAI semantic convention version is being used.
   *
   * @returns GenAIConventionVersion.LatestExperimental if using latest conventions,
   *   GenAIConventionVersion.Legacy otherwise
   */
  private detectConventionVersion(span: ReadableSpanLike): GenAIConventionVersion {
    if (span.attributes && 'gen_ai.provider.name' in span.attributes) {
      return GenAIConventionVersion.LatestExperimental
    }
    return GenAIConventionVersion.Legacy
  }

  /**
   * Helper method to determine if latest conventions should be used.
   *
   * @returns True if LatestExperimental, False if Legacy
   */
  private useLatestConventions(): boolean {
    return this.conventionVersion === GenAIConventionVersion.LatestExperimental
  }

  private convertTrace(traceId: string, otelSpans: ReadableSpanLike[], sessionId: string): Trace {
    const convertedSpans: Span[] = []

    for (const span of otelSpans) {
      try {
        const operationName = span.attributes ? (span.attributes['gen_ai.operation.name'] ?? '') : ''

        if (operationName === 'chat') {
          const inferenceSpan = this.convertInferenceSpan(span, sessionId)
          if (inferenceSpan.messages.length > 0) {
            convertedSpans.push(inferenceSpan)
          }
        } else if (operationName === 'execute_tool') {
          convertedSpans.push(this.convertToolExecutionSpan(span, sessionId))
        } else if (operationName === 'invoke_agent') {
          convertedSpans.push(this.convertAgentInvocationSpan(span, sessionId))
        }
      } catch {
        // Failed to convert span; skip it.
      }
    }

    return new Trace({ spans: convertedSpans, traceId, sessionId })
  }

  private createSpanInfo(span: ReadableSpanLike, sessionId: string): SpanInfo {
    return new SpanInfo({
      traceId: extractTraceId(span),
      spanId: extractSpanId(span),
      sessionId,
      parentSpanId: extractParentSpanId(span),
      startTime: hrTimeToDate(span.startTime ?? span.start_time ?? 0),
      endTime: hrTimeToDate(span.endTime ?? span.end_time ?? 0),
    })
  }

  private parseJsonAttr(attributes: Record<string, any> | null | undefined, key: string, defaultValue = '[]'): any {
    try {
      const value = attributes?.[key] ?? defaultValue
      return JSON.parse(String(value))
    } catch {
      return JSON.parse(defaultValue)
    }
  }

  private processUserMessage(contentList: Record<string, any>[]): (TextContent | ToolResultContent)[] {
    return contentList.filter((item) => 'text' in item).map((item) => new TextContent({ text: item.text as string }))
  }

  private processAssistantContent(contentList: Record<string, any>[]): (TextContent | ToolCallContent)[] {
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
      const resultText = joinToolResultContent(toolResult.content)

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

  private convertInferenceSpan(span: ReadableSpanLike, sessionId: string): InferenceSpan {
    const spanInfo = this.createSpanInfo(span, sessionId)

    const messages = this.useLatestConventions()
      ? this.extractMessagesFromInferenceDetails(span)
      : this.extractMessagesFromEvents(span)

    return new InferenceSpan({ spanInfo, messages, metadata: {} })
  }

  /** Extract messages from legacy event format (gen_ai.user.message, etc.). */
  private extractMessagesFromEvents(span: ReadableSpanLike): (UserMessage | AssistantMessage)[] {
    const messages: (UserMessage | AssistantMessage)[] = []

    for (const event of span.events ?? []) {
      try {
        if (event.name === 'gen_ai.user.message') {
          const contentList = this.parseJsonAttr(event.attributes, 'content')
          const userContent = this.processUserMessage(contentList)
          if (userContent.length > 0) {
            messages.push(new UserMessage({ content: userContent }))
          }
        } else if (event.name === 'gen_ai.assistant.message') {
          const contentList = this.parseJsonAttr(event.attributes, 'content')
          const assistantContent = this.processAssistantContent(contentList)
          if (assistantContent.length > 0) {
            messages.push(new AssistantMessage({ content: assistantContent }))
          }
        } else if (event.name === 'gen_ai.tool.message') {
          const contentList = this.parseJsonAttr(event.attributes, 'content')
          const toolResultContent = this.processToolResults(contentList)
          if (toolResultContent.length > 0) {
            messages.push(new UserMessage({ content: toolResultContent }))
          }
        } else if (event.name === 'gen_ai.choice') {
          const messageList = this.parseJsonAttr(event.attributes, 'message')
          const assistantContent = this.processAssistantContent(messageList)
          if (assistantContent.length > 0) {
            messages.push(new AssistantMessage({ content: assistantContent }))
          }
        }
      } catch {
        // Failed to process event; skip it.
      }
    }

    return messages
  }

  /** Extract messages from latest event format (gen_ai.client.inference.operation.details). */
  private extractMessagesFromInferenceDetails(span: ReadableSpanLike): (UserMessage | AssistantMessage)[] {
    const messages: (UserMessage | AssistantMessage)[] = []

    for (const event of span.events ?? []) {
      try {
        if (event.name === 'gen_ai.client.inference.operation.details') {
          const eventAttributes = event.attributes
          if (!eventAttributes) {
            continue
          }
          // Check for input messages
          if ('gen_ai.input.messages' in eventAttributes) {
            const inputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.input.messages')
            for (const msg of inputMessages) {
              const inputContent = this.convertInferenceMessages(msg)
              if (inputContent) {
                messages.push(inputContent)
              }
            }
          }

          // Check for output messages
          if ('gen_ai.output.messages' in eventAttributes) {
            const outputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.output.messages')
            for (const msg of outputMessages) {
              const outputContent = this.convertInferenceMessages(msg)
              if (outputContent) {
                messages.push(outputContent)
              }
            }
          }
        }
      } catch {
        // Failed to process inference details event; skip it.
      }
    }

    return messages
  }

  /**
   * Convert OTEL message format (with parts) to internal message types.
   *
   * @param otelMsg - Message in OTEL format with 'role' and 'parts' fields
   * @returns UserMessage or AssistantMessage, or null if conversion fails
   */
  private convertInferenceMessages(otelMsg: Record<string, any>): UserMessage | AssistantMessage | null {
    try {
      const role = otelMsg.role ?? ''
      const parts = otelMsg.parts ?? []

      if (role === 'assistant') {
        const assistantContent: (TextContent | ToolCallContent)[] = []

        for (const part of parts) {
          const partType = part.type ?? ''

          if (partType === 'text') {
            assistantContent.push(new TextContent({ text: part.content ?? '' }))
          } else if (partType === 'tool_call') {
            assistantContent.push(
              new ToolCallContent({
                name: part.name ?? '',
                arguments: part.arguments ?? {},
                toolCallId: part.id ?? null,
              }),
            )
          }
        }
        return assistantContent.length > 0 ? new AssistantMessage({ content: assistantContent }) : null
      }

      // Tool messages are represented as UserMessage with ToolResultContent
      const content: (TextContent | ToolResultContent)[] = []

      for (const part of parts) {
        const partType = part.type ?? ''

        if (partType === 'text') {
          content.push(new TextContent({ text: part.content ?? '' }))
        }

        if (partType === 'tool_call_response') {
          const responseText = responseToText(part.response ?? [])

          content.push(
            new ToolResultContent({
              content: responseText,
              toolCallId: part.id ?? null,
            }),
          )
        }
      }
      return content.length > 0 ? new UserMessage({ content }) : null
    } catch {
      // Failed to convert OTEL message.
      return null
    }
  }

  private convertToolExecutionSpan(span: ReadableSpanLike, sessionId: string): ToolExecutionSpan {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}

    const toolName = String(attrs['gen_ai.tool.name'] ?? '')
    const toolCallId = String(attrs['gen_ai.tool.call.id'] ?? '')
    const toolStatus = attrs['gen_ai.tool.status'] ?? attrs['tool.status'] ?? ''
    const toolError = toolStatus === 'success' ? null : toolStatus ? String(toolStatus) : null

    let toolArguments: Record<string, any> = {}
    let toolResultContent = ''

    if (this.useLatestConventions()) {
      // Extract from gen_ai.client.inference.operation.details events
      for (const event of span.events ?? []) {
        try {
          if (event.name === 'gen_ai.client.inference.operation.details') {
            const eventAttributes = event.attributes
            if (!eventAttributes) {
              continue
            }
            if ('gen_ai.input.messages' in eventAttributes) {
              const inputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.input.messages')
              if (inputMessages.length > 0 && inputMessages[0].parts?.length) {
                const part = inputMessages[0].parts[0]
                if (part.type === 'tool_call') {
                  toolArguments = part.arguments ?? {}
                }
              }
            }

            if ('gen_ai.output.messages' in eventAttributes) {
              const outputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.output.messages')
              if (outputMessages.length > 0 && outputMessages[0].parts?.length) {
                const part = outputMessages[0].parts[0]
                if (part.type === 'tool_call_response') {
                  toolResultContent = responseToText(part.response ?? [])
                }
              }
            }
          }
        } catch {
          // Failed to process tool event; skip it.
        }
      }
    } else {
      for (const event of span.events ?? []) {
        try {
          const eventAttributes = event.attributes
          if (!eventAttributes) {
            continue
          }
          if (event.name === 'gen_ai.tool.message') {
            toolArguments = this.parseJsonAttr(eventAttributes, 'content', '{}')
          } else if (event.name === 'gen_ai.choice') {
            const messageList = this.parseJsonAttr(eventAttributes, 'message')
            toolResultContent = messageList.length > 0 ? (messageList[0].text ?? '') : ''
          }
        } catch {
          // Failed to process tool event; skip it.
        }
      }
    }

    const toolCall = new ToolCall({ name: toolName, arguments: toolArguments, toolCallId })
    const toolResult = new ToolResult({ content: toolResultContent, error: toolError, toolCallId })

    return new ToolExecutionSpan({ spanInfo, toolCall, toolResult, metadata: {} })
  }

  private convertAgentInvocationSpan(span: ReadableSpanLike, sessionId: string): AgentInvocationSpan {
    const spanInfo = this.createSpanInfo(span, sessionId)

    let userPrompt = ''
    let agentResponse = ''
    let availableTools: ToolConfig[] = []

    try {
      const toolNames = this.parseJsonAttr(span.attributes, 'gen_ai.agent.tools')
      availableTools = toolNames.map((name: string) => new ToolConfig({ name }))
    } catch {
      // Failed to parse available tools.
    }

    if (this.useLatestConventions()) {
      for (const event of span.events ?? []) {
        try {
          if (event.name === 'gen_ai.client.inference.operation.details') {
            const eventAttributes = event.attributes
            if (!eventAttributes) {
              continue
            }
            if ('gen_ai.input.messages' in eventAttributes) {
              const inputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.input.messages')
              if (inputMessages.length > 0 && inputMessages[0].parts?.length) {
                const parts = inputMessages[0].parts
                for (const part of parts) {
                  if (part.type === 'text') {
                    userPrompt = part.content ?? ''
                    break
                  }
                }
              }
            }

            if ('gen_ai.output.messages' in eventAttributes) {
              const outputMessages = this.parseJsonAttr(eventAttributes, 'gen_ai.output.messages')
              if (outputMessages.length > 0 && outputMessages[0].parts?.length) {
                const parts = outputMessages[0].parts
                for (const part of parts) {
                  if (part.type === 'text') {
                    agentResponse = part.content ?? ''
                    break
                  }
                }
              }
            }
          }
        } catch {
          // Failed to process agent event; skip it.
        }
      }
    } else {
      for (const event of span.events ?? []) {
        try {
          const eventAttributes = event.attributes
          if (!eventAttributes) {
            continue
          }
          if (event.name === 'gen_ai.user.message') {
            const contentList = this.parseJsonAttr(eventAttributes, 'content')
            userPrompt = contentList.length > 0 ? (contentList[0].text ?? '') : ''
          } else if (event.name === 'gen_ai.choice') {
            const msg = eventAttributes.message ?? ''
            agentResponse = String(msg)
          }
        } catch {
          // Failed to process agent event; skip it.
        }
      }
    }

    return new AgentInvocationSpan({
      spanInfo,
      userPrompt,
      agentResponse,
      availableTools,
      metadata: {},
    })
  }
}

// --- ReadableSpan field extraction helpers ---

function hexId(value: unknown, width: number): string {
  if (typeof value === 'string') {
    // Already-hex string: normalize to lowercase, left-pad.
    return value.padStart(width, '0')
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return BigInt(value).toString(16).padStart(width, '0')
  }
  return ''.padStart(width, '0')
}

function extractTraceId(span: ReadableSpanLike): string {
  const context = span.spanContext?.() ?? span.context ?? {}
  const raw = (context as any).traceId ?? (context as any).trace_id
  return hexId(raw, 32)
}

function extractSpanId(span: ReadableSpanLike): string {
  const context = span.spanContext?.() ?? span.context ?? {}
  const raw = (context as any).spanId ?? (context as any).span_id
  return hexId(raw, 16)
}

function extractParentSpanId(span: ReadableSpanLike): string | null {
  const parent = span.parentSpanContext ?? span.parent
  if (!parent) {
    return null
  }
  const raw = (parent as any).spanId ?? (parent as any).span_id
  if (raw === null || raw === undefined) {
    return null
  }
  return hexId(raw, 16)
}

/** Convert a nanosecond int or an OTEL HrTime ([seconds, nanos]) to a Date. */
function hrTimeToDate(value: unknown): Date {
  if (Array.isArray(value) && value.length >= 2) {
    return new Date(Number(value[0]) * 1000 + Number(value[1]) / 1e6)
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return new Date(Number(value) / 1e6)
  }
  return new Date(0)
}
