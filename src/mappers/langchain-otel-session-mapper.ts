/**
 * LangChainOtelSessionMapper - Maps Traceloop/OpenLLMetry LangChain traces to Session format.
 *
 * Handles traces with scope: opentelemetry.instrumentation.langchain
 * (produced by opentelemetry-instrumentation-langchain from Traceloop's OpenLLMetry project)
 *
 * Supports two trace formats:
 * 1. ADOT/CloudWatch: Messages in span_events[].body.input/output.messages
 * 2. Live instrumentation: Messages in gen_ai.* / traceloop.entity.* attributes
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
import {
  ADOT_INPUT_STR_KEY,
  ADOT_LANGGRAPH_NAME,
  ADOT_ROLE_UNKNOWN,
  ADOT_TOOL_CALL_WITH_CONTEXT,
  ATTR_LLM_REQUEST_TYPE,
  ATTR_TRACELOOP_ENTITY_INPUT,
  ATTR_TRACELOOP_ENTITY_NAME,
  ATTR_TRACELOOP_ENTITY_OUTPUT,
  ATTR_TRACELOOP_SPAN_KIND,
  KIND_TOOL,
  KIND_WORKFLOW,
  LLM_TYPE_CHAT,
  SCOPE_LANGCHAIN_OTEL,
} from './constants.js'
import { normalizeToFlatSpans, type NormalizedSpan, type SessionMapper } from './session-mapper.js'

/**
 * Maps Traceloop/OpenLLMetry LangChain traces to Session format.
 *
 * This mapper handles traces with scope 'opentelemetry.instrumentation.langchain',
 * produced by Traceloop's OpenLLMetry project (opentelemetry-instrumentation-langchain).
 *
 * Span type detection (using Traceloop attributes):
 * - Inference spans: llm.request.type == "chat"
 * - Tool execution spans: traceloop.span.kind == "tool"
 * - Agent invocation spans: traceloop.span.kind == "workflow"
 *
 * Supported trace formats:
 * - ADOT/CloudWatch: Messages in span_events[].body.input/output.messages
 * - Live instrumentation: Messages in gen_ai.* / traceloop.entity.* attributes
 */
export class LangChainOtelSessionMapper implements SessionMapper<any> {
  // Cache: span_id → [input_messages, output_messages] from getMessagesFromSpanEvents
  // Avoids re-parsing span_events body during detection and again during conversion.
  // Reset at the start of each mapToSession call.
  private spanMessagesCache = new Map<string, [Record<string, any>[], Record<string, any>[]]>()
  // Cache: span_id → parsed input body from parseAdotBody
  private adotBodyCache = new Map<string, any>()

  /**
   * Map LangChain OTEL spans to Session format.
   *
   * @param data - Trace data in various formats (flat list, grouped by trace_id, list of trace objects)
   * @param sessionId - Session identifier
   * @returns Session object ready for evaluation
   */
  mapToSession(data: any, sessionId: string): Session {
    this.spanMessagesCache = new Map()
    this.adotBodyCache = new Map()

    // Normalize input to flat spans
    const spans = normalizeToFlatSpans(data)

    // Filter to only spans from this scope
    const langchainSpans = spans.filter((s) => this.getScopeName(s) === SCOPE_LANGCHAIN_OTEL)

    // Group spans by trace_id
    const grouped = new Map<string, NormalizedSpan[]>()
    for (const span of langchainSpans) {
      const traceId = span.trace_id ?? ''
      const list = grouped.get(traceId) ?? []
      list.push(span)
      grouped.set(traceId, list)
    }

    // Build traces
    const resultTraces: Trace[] = []
    for (const [traceId, traceSpans] of grouped) {
      const trace = this.buildTrace(traceId, traceSpans, sessionId)
      if (trace.spans.length > 0) {
        resultTraces.push(trace)
      }
    }

    return new Session({ traces: resultTraces, sessionId })
  }

  /**
   * Build a Trace from spans with the same trace_id.
   *
   * Tools are collected from inference spans and passed to agent invocation spans,
   * since LangGraph stores tool definitions in inference spans, not agent spans.
   */
  private buildTrace(traceId: string, spans: NormalizedSpan[], sessionId: string): Trace {
    let convertedSpans: Span[] = []
    // Local tools accumulator — populated by inference spans, consumed by agent spans
    const traceTools = new Map<string, ToolConfig>()

    for (const span of spans) {
      try {
        if (this.isInferenceSpan(span)) {
          const inferenceSpan = this.convertInferenceSpan(span, sessionId, traceTools)
          if (inferenceSpan && inferenceSpan.messages.length > 0) {
            convertedSpans.push(inferenceSpan)
          }
        } else if (this.isToolExecutionSpan(span)) {
          const toolSpan = this.convertToolExecutionSpan(span, sessionId)
          if (toolSpan) {
            convertedSpans.push(toolSpan)
          }
        } else if (this.isAgentInvocationSpan(span)) {
          const agentSpan = this.convertAgentInvocationSpan(span, sessionId, traceTools)
          if (agentSpan) {
            convertedSpans.push(agentSpan)
          }
        }
      } catch {
        // Failed to convert span; skip it.
      }
    }

    // In multi-agent LangGraph systems, each nested sub-graph (from
    // create_react_agent) produces its own kwargs.name="LangGraph" record
    // in ADOT, creating multiple AgentInvocationSpans with intermediate data.
    // The root graph is always the LAST one (outermost scope finishes last).
    // Keep only the root to match the live path behavior where Traceloop
    // only marks the outermost graph as traceloop.span.kind="workflow".
    const agentSpans = convertedSpans.filter((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)
    if (agentSpans.length > 1) {
      const root = agentSpans[agentSpans.length - 1]!
      convertedSpans = convertedSpans.filter((s) => !(s instanceof AgentInvocationSpan) || s === root)
    }

    // If no tools found from attributes (common in ADOT), build from converted tool spans
    if (traceTools.size === 0) {
      for (const converted of convertedSpans) {
        if (converted instanceof ToolExecutionSpan) {
          const name = converted.toolCall.name
          if (name && !traceTools.has(name)) {
            traceTools.set(name, new ToolConfig({ name, description: null, parameters: null }))
          }
        }
      }
      // Back-fill available_tools into any AgentInvocationSpan already created
      if (traceTools.size > 0) {
        const toolsList = [...traceTools.values()].sort((a, b) => a.name.localeCompare(b.name))
        for (const converted of convertedSpans) {
          if (converted instanceof AgentInvocationSpan && converted.availableTools.length === 0) {
            converted.availableTools = toolsList
          }
        }
      }
    }

    return new Trace({ spans: convertedSpans, traceId, sessionId })
  }

  // =========================================================================
  // Span Type Detection
  // =========================================================================

  /**
   * Check if span is an LLM inference span.
   *
   * Detection:
   * 1. Live instrumentation: llm.request.type == "chat"
   * 2. ADOT body: role == "unknown" with raw string content (direct LLM I/O)
   */
  isInferenceSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    if (attrs[ATTR_LLM_REQUEST_TYPE] === LLM_TYPE_CHAT) {
      return true
    }

    // ADOT fallback: records with role="unknown" and raw string content are LLM calls
    const [inputMessages] = this.getMessagesFromSpanEvents(span)
    if (inputMessages.length > 0 && inputMessages[0]!.role === ADOT_ROLE_UNKNOWN) {
      return true
    }

    return false
  }

  /**
   * Check if span is a tool execution span.
   *
   * Detection:
   * 1. Live instrumentation: traceloop.span.kind == "tool"
   * 2. ADOT body: input has "input_str" key (direct tool call format)
   */
  isToolExecutionSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    if (attrs[ATTR_TRACELOOP_SPAN_KIND] === KIND_TOOL) {
      return true
    }

    // ADOT fallback: "input_str" is the direct tool invocation format.
    // Note: "tool_call_with_context" records are graph-level wrappers that
    // duplicate the actual tool call — skip them to avoid duplicate spans.
    const inParsed = this.parseAdotBody(span)
    if (isDict(inParsed) && ADOT_INPUT_STR_KEY in inParsed) {
      return true
    }

    return false
  }

  /**
   * Check if span is an agent invocation span.
   *
   * Detection:
   * 1. Live instrumentation: traceloop.span.kind == "workflow"
   * 2. ADOT body: kwargs.name == "LangGraph" (root graph node only)
   *
   * Only the root LangGraph node should become an AgentInvocationSpan.
   * Intermediate nodes (Prompt, call_model, should_continue, agent,
   * RunnableSequence, tools) are internal graph steps and must be skipped.
   */
  isAgentInvocationSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    if (attrs[ATTR_TRACELOOP_SPAN_KIND] === KIND_WORKFLOW) {
      return true
    }

    // ADOT fallback: only the root LangGraph node is the agent invocation
    const inParsed = this.parseAdotBody(span)
    if (isDict(inParsed)) {
      const kwargs = inParsed.kwargs
      if (isDict(kwargs) && kwargs.name === ADOT_LANGGRAPH_NAME) {
        return true
      }
    }

    return false
  }

  /**
   * Parse the input content from the first ADOT body message.
   *
   * Returns the parsed JSON object or raw string, or null if no body found.
   * Result is cached per span_id to avoid re-parsing across detection methods.
   */
  private parseAdotBody(span: NormalizedSpan): any {
    const spanId = span.span_id ?? ''
    if (this.adotBodyCache.has(spanId)) {
      return this.adotBodyCache.get(spanId)
    }

    const [inputMessages] = this.getMessagesFromSpanEvents(span)
    let result: any
    if (inputMessages.length === 0) {
      result = null
    } else {
      const inContent = inputMessages[0]!.content ?? ''
      result = typeof inContent === 'string' ? this.safeJsonParse(inContent) : inContent
    }

    if (spanId) {
      this.adotBodyCache.set(spanId, result)
    }
    return result
  }

  // =========================================================================
  // Span Conversion
  // =========================================================================

  /** Convert OTEL span to InferenceSpan. */
  private convertInferenceSpan(
    span: NormalizedSpan,
    sessionId: string,
    traceTools: Map<string, ToolConfig>,
  ): InferenceSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}

    // Extract available tools from attributes and accumulate for agent span
    const tools = this.extractToolsFromAttributes(attrs)
    for (const [name, tool] of tools) {
      traceTools.set(name, tool)
    }

    // Extract messages from span events
    const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

    const messages: (UserMessage | AssistantMessage)[] = []

    // Process user message
    if (inputMessages.length > 0) {
      const userMsg = this.extractUserMessage(inputMessages[inputMessages.length - 1]!, inputMessages.length - 1, attrs)
      if (userMsg) {
        messages.push(userMsg)
      }
    }

    // Process assistant message
    if (outputMessages.length > 0) {
      const assistantMsg = this.extractAssistantMessage(
        outputMessages[outputMessages.length - 1]!,
        outputMessages.length - 1,
        attrs,
      )
      if (assistantMsg) {
        messages.push(assistantMsg)
      }
    }

    if (messages.length === 0) {
      return null
    }

    return new InferenceSpan({ spanInfo, messages, metadata: {} })
  }

  /**
   * Convert OTEL span to ToolExecutionSpan.
   *
   * Handles two formats:
   * 1. ADOT/CloudWatch: Data in span_events[].body.input/output.messages
   * 2. Live instrumentation: Data in traceloop.entity.input/output attributes
   */
  private convertToolExecutionSpan(span: NormalizedSpan, sessionId: string): ToolExecutionSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}

    let toolName: string | null = attrs[ATTR_TRACELOOP_ENTITY_NAME] ?? null
    let toolParameters: Record<string, any> | null = null
    let toolOutputContent: string | null = null
    let toolCallId: string | null = null
    let toolStatus: string | null = null

    // Try ADOT/CloudWatch format first (span_events)
    const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

    if (inputMessages.length > 0 && outputMessages.length > 0) {
      const [inParsed, outParsed] = this.parseAdotToolContent(inputMessages, outputMessages)

      // Extract tool parameters from input
      if (isDict(inParsed)) {
        const inputs = inParsed.inputs
        if (isDict(inputs)) {
          // tool_call_with_context: {"inputs": {"__type": "tool_call_with_context", "tool_call": {...}}}
          if (inputs.__type === ADOT_TOOL_CALL_WITH_CONTEXT) {
            const tc = inputs.tool_call ?? {}
            toolParameters = tc.args ?? {}
            toolName = toolName ?? tc.name ?? null
            toolCallId = toolCallId ?? tc.id ?? null
          } else {
            // Direct inputs dict: {"inputs": {"a": 1, "b": 2}}
            toolParameters = inputs
          }
        }
        if (toolParameters === null && ADOT_INPUT_STR_KEY in inParsed) {
          const paramsParsed = this.safeJsonParse(inParsed[ADOT_INPUT_STR_KEY] ?? '')
          if (isDict(paramsParsed)) {
            toolParameters = paramsParsed
          }
        }
      }

      // Extract tool output, name, call_id from output
      if (isDict(outParsed)) {
        let lcKwargs = this.extractLcKwargs(outParsed, 'output')
        if (lcKwargs === null) {
          lcKwargs = this.extractLcKwargs(outParsed, 'outputs')
        }
        if (lcKwargs) {
          toolOutputContent = String(lcKwargs.content ?? '')
          toolCallId = toolCallId ?? lcKwargs.tool_call_id ?? null
          toolStatus = lcKwargs.status ?? toolStatus
          toolName = toolName ?? lcKwargs.name ?? null
        }
        // Also check top-level kwargs for name
        const topKwargs = outParsed.kwargs ?? {}
        if (isDict(topKwargs)) {
          toolName = toolName ?? topKwargs.name ?? null
        }
      }
    } else {
      // Live format - extract from traceloop.entity.* attributes
      const entityInput = attrs[ATTR_TRACELOOP_ENTITY_INPUT] ?? ''
      const entityOutput = attrs[ATTR_TRACELOOP_ENTITY_OUTPUT] ?? ''

      if (entityInput) {
        const parsed = this.safeJsonParse(entityInput)
        if (isDict(parsed)) {
          if ('inputs' in parsed && isDict(parsed.inputs)) {
            toolParameters = parsed.inputs
          } else if (ADOT_INPUT_STR_KEY in parsed) {
            const paramsParsed = this.safeJsonParse(parsed[ADOT_INPUT_STR_KEY] ?? '')
            if (isDict(paramsParsed)) {
              toolParameters = paramsParsed
            }
          }
        }
      }

      if (entityOutput) {
        const parsed = this.safeJsonParse(entityOutput)
        const lcKwargs = isDict(parsed) ? this.extractLcKwargs(parsed, 'output') : null
        if (lcKwargs) {
          toolOutputContent = String(lcKwargs.content ?? '')
          toolCallId = lcKwargs.tool_call_id ?? null
          toolStatus = lcKwargs.status ?? toolStatus
        }
      }
    }

    // Validate required fields
    if (!toolName || toolParameters === null || toolOutputContent === null) {
      // Missing required fields for tool span.
      return null
    }

    const toolCall = new ToolCall({ name: toolName, arguments: toolParameters || {}, toolCallId })
    const toolResult = new ToolResult({
      content: toolOutputContent || '',
      error: toolStatus === 'success' || toolStatus === null ? null : toolStatus,
      toolCallId,
    })

    return new ToolExecutionSpan({ spanInfo, toolCall, toolResult, metadata: {} })
  }

  /**
   * Convert OTEL span to AgentInvocationSpan.
   *
   * Handles two formats:
   * 1. ADOT/CloudWatch: Data in span_events[].body.input/output.messages
   * 2. Live instrumentation: Data in traceloop.entity.input/output attributes
   */
  private convertAgentInvocationSpan(
    span: NormalizedSpan,
    sessionId: string,
    traceTools: Map<string, ToolConfig>,
  ): AgentInvocationSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}

    let userQuery: string | null = null
    let agentResponse: string | null = null

    // Try ADOT/CloudWatch format first (span_events)
    const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

    if (inputMessages.length > 0 && outputMessages.length > 0) {
      // ADOT format
      userQuery = this.extractUserPromptFromInput(inputMessages)
      agentResponse = this.extractAgentResponseFromOutput(outputMessages)
    } else {
      // Live format - extract from traceloop.entity.* attributes
      const entityInput = attrs[ATTR_TRACELOOP_ENTITY_INPUT] ?? ''
      const entityOutput = attrs[ATTR_TRACELOOP_ENTITY_OUTPUT] ?? ''

      if (entityInput) {
        const parsed = this.safeJsonParse(entityInput)
        if (isDict(parsed) && 'inputs' in parsed) {
          const inputs = parsed.inputs
          if (isDict(inputs) && 'messages' in inputs) {
            userQuery = this.getLastMessageText(inputs.messages)
          }
        }
      }

      if (entityOutput) {
        const parsed = this.safeJsonParse(entityOutput)
        if (isDict(parsed) && 'outputs' in parsed) {
          const outputs = parsed.outputs
          if (isDict(outputs) && 'messages' in outputs) {
            agentResponse = this.getLastMessageText(outputs.messages)
          }
        }
      }
    }

    if (userQuery === null || agentResponse === null) {
      // Missing user_query or agent_response.
      return null
    }

    const availableTools = [...traceTools.values()].sort((a, b) => a.name.localeCompare(b.name))

    return new AgentInvocationSpan({
      spanInfo,
      userPrompt: userQuery,
      agentResponse,
      availableTools,
      metadata: {},
    })
  }

  // =========================================================================
  // Helper Methods
  // =========================================================================

  /** Extract scope name from span. */
  private getScopeName(span: NormalizedSpan): string {
    const scope = span.scope ?? {}
    return isDict(scope) ? (scope.name ?? '') : ''
  }

  /** Create SpanInfo from span dict. */
  private createSpanInfo(span: NormalizedSpan, sessionId: string): SpanInfo {
    const startTime = this.parseTimestamp(span.start_time)
    const endTime = this.parseTimestamp(span.end_time)

    return new SpanInfo({
      traceId: span.trace_id ?? null,
      spanId: span.span_id ?? null,
      sessionId,
      parentSpanId: span.parent_span_id ?? null,
      startTime,
      endTime,
    })
  }

  /** Parse timestamp from various formats. */
  private parseTimestamp(value: unknown): Date {
    if (value === null || value === undefined) {
      return new Date()
    }
    if (value instanceof Date) {
      return value
    }
    if (typeof value === 'string') {
      let normalized = value
      if (normalized.endsWith('Z')) {
        normalized = normalized.slice(0, -1) + '+00:00'
      }
      const date = new Date(normalized)
      return Number.isNaN(date.getTime()) ? new Date() : date
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      let numeric = Number(value)
      // Handle nanoseconds
      if (numeric > 1e12) {
        numeric = numeric / 1e9
      }
      return new Date(numeric * 1000)
    }
    return new Date()
  }

  /** Safely parse JSON content. */
  private safeJsonParse(content: unknown): any {
    if (isDict(content)) {
      return content
    }
    if (typeof content === 'string') {
      try {
        return JSON.parse(content)
      } catch {
        return content
      }
    }
    return content
  }

  /** Parse and return [input_parsed, output_parsed] from ADOT body messages. */
  private parseAdotToolContent(
    inputMessages: Record<string, any>[],
    outputMessages: Record<string, any>[],
  ): [any, any] {
    const inContent = inputMessages[inputMessages.length - 1]!.content ?? ''
    const inParsed = typeof inContent === 'string' ? this.safeJsonParse(inContent) : inContent

    const outContent = outputMessages[outputMessages.length - 1]!.content ?? ''
    const outParsed = typeof outContent === 'string' ? this.safeJsonParse(outContent) : outContent

    return [inParsed, outParsed]
  }

  /**
   * Extract kwargs from a LangChain serialized object at parsed[key].
   *
   * Handles: {"output": {"lc": 1, "kwargs": {...}}}
   * Also handles list of LC objects: {"outputs": [{"lc": 1, "kwargs": {...}}]}
   * Also handles nested messages: {"outputs": {"messages": [{"kwargs": {...}}]}}
   */
  private extractLcKwargs(parsed: Record<string, any>, key: string): Record<string, any> | null {
    const obj = parsed[key]
    if (isDict(obj)) {
      if ('kwargs' in obj) {
        return obj.kwargs
      }
      // Nested messages list
      if ('messages' in obj) {
        const msgs = obj.messages
        if (Array.isArray(msgs) && msgs.length > 0) {
          const last = msgs[msgs.length - 1]
          if (isDict(last) && 'kwargs' in last) {
            return last.kwargs
          }
        }
      }
    }
    if (Array.isArray(obj) && obj.length > 0) {
      const last = obj[obj.length - 1]
      if (isDict(last) && 'kwargs' in last) {
        return last.kwargs
      }
    }
    return null
  }

  /**
   * Extract input and output messages from span events or attributes.
   *
   * Handles two formats:
   * 1. ADOT/CloudWatch: Messages in span_events[].body.input/output.messages
   * 2. Live instrumentation: Messages in gen_ai.prompt.* / gen_ai.completion.* attributes
   */
  private getMessagesFromSpanEvents(span: NormalizedSpan): [Record<string, any>[], Record<string, any>[]] {
    const spanId = span.span_id ?? ''
    if (this.spanMessagesCache.has(spanId)) {
      return this.spanMessagesCache.get(spanId)!
    }

    const result = this.extractMessagesFromSpan(span)
    if (spanId) {
      this.spanMessagesCache.set(spanId, result)
    }
    return result
  }

  /** Extract messages without caching — called by getMessagesFromSpanEvents. */
  private extractMessagesFromSpan(span: NormalizedSpan): [Record<string, any>[], Record<string, any>[]] {
    // Try ADOT/CloudWatch format first (span_events)
    const spanEvents = span.span_events ?? []
    for (const event of spanEvents) {
      const eventName = event.event_name ?? ''
      if (eventName === SCOPE_LANGCHAIN_OTEL) {
        const body = event.body ?? {}
        const inputGroup = body.input ?? {}
        const outputGroup = body.output ?? {}
        const inputMsgs = inputGroup.messages ?? []
        const outputMsgs = outputGroup.messages ?? []
        if (inputMsgs.length > 0 || outputMsgs.length > 0) {
          return [inputMsgs, outputMsgs]
        }
      }
    }

    // Fallback to live instrumentation format (gen_ai.* attributes)
    const attrs = span.attributes ?? {}
    const inputMessages = this.extractMessagesFromGenAiAttrs(attrs, 'prompt')
    const outputMessages = this.extractMessagesFromGenAiAttrs(attrs, 'completion')

    return [inputMessages, outputMessages]
  }

  /**
   * Extract messages from gen_ai.prompt.* or gen_ai.completion.* attributes.
   *
   * @param attrs - Span attributes dict
   * @param msgType - Either "prompt" (for input) or "completion" (for output)
   * @returns List of message dicts with 'role' and 'content' keys
   */
  private extractMessagesFromGenAiAttrs(attrs: Record<string, any>, msgType: string): Record<string, any>[] {
    const messages: Record<string, any>[] = []
    let idx = 0

    for (;;) {
      const roleKey = `gen_ai.${msgType}.${idx}.role`
      const contentKey = `gen_ai.${msgType}.${idx}.content`

      const role = attrs[roleKey]
      const content = attrs[contentKey]

      if (content === null || content === undefined) {
        break
      }

      messages.push({
        role: role || (msgType === 'prompt' ? 'user' : 'assistant'),
        content,
      })
      idx += 1
    }

    return messages
  }

  /** Extract tool definitions from llm.request.functions.* attributes. */
  private extractToolsFromAttributes(attrs: Record<string, any>): Map<string, ToolConfig> {
    const tools = new Map<string, ToolConfig>()

    // Find all function indices
    const indices = new Set<string>()
    for (const key of Object.keys(attrs)) {
      if (key.startsWith('llm.request.functions.') && key.endsWith('.name')) {
        const idx = key.split('.')[3]
        if (idx !== undefined && /^\d+$/.test(idx)) {
          indices.add(idx)
        }
      }
    }

    for (const idx of indices) {
      const name = attrs[`llm.request.functions.${idx}.name`]
      if (name) {
        const description = attrs[`llm.request.functions.${idx}.description`] ?? null
        const paramsStr = attrs[`llm.request.functions.${idx}.parameters`]
        let parameters: Record<string, any> | null = null
        if (paramsStr) {
          try {
            parameters = JSON.parse(paramsStr)
          } catch {
            // ignore malformed parameters
          }
        }
        tools.set(name, new ToolConfig({ name, description, parameters }))
      }
    }

    return tools
  }

  /** Extract user message from span event message. */
  private extractUserMessage(
    message: Record<string, any>,
    index: number,
    attrs: Record<string, any>,
  ): UserMessage | null {
    const content: (TextContent | ToolResultContent)[] = []

    // Check if this is a tool result message
    const [isToolMsg, toolCallId] = this.checkToolResultMessage(index, attrs)

    const msgContent = message.content ?? ''
    if (typeof msgContent === 'string') {
      // ADOT double-encodes strings — decode outer JSON quotes if present
      let text: any = msgContent.startsWith('"') ? this.safeJsonParse(msgContent) : msgContent
      if (typeof text !== 'string') {
        text = msgContent
      }
      if (isToolMsg) {
        content.push(new ToolResultContent({ content: text, error: null, toolCallId }))
      } else if (text) {
        content.push(new TextContent({ text }))
      }
      if (content.length > 0) {
        return new UserMessage({ content })
      }
    }

    return null
  }

  /** Extract assistant message from span event message. */
  private extractAssistantMessage(
    message: Record<string, any>,
    index: number,
    attrs: Record<string, any>,
  ): AssistantMessage | null {
    const content: (TextContent | ToolCallContent)[] = []

    const msgContent = message.content ?? ''
    if (typeof msgContent === 'string') {
      // ADOT double-encodes empty strings as '""' — decode and skip if empty
      let text: any = msgContent.startsWith('"') ? this.safeJsonParse(msgContent) : msgContent
      if (typeof text !== 'string') {
        text = msgContent
      }
      if (text) {
        content.push(new TextContent({ text }))
      }

      // Check for tool calls
      const toolCalls = this.getAssistantToolCalls(index, attrs)
      content.push(...toolCalls)

      if (content.length > 0) {
        return new AssistantMessage({ content })
      }
    }

    return null
  }

  /** Check if message at index is a tool result. */
  private checkToolResultMessage(index: number, attrs: Record<string, any>): [boolean, string] {
    const roleKey = `gen_ai.prompt.${index}.role`
    if (attrs[roleKey] === 'tool') {
      const toolCallIdKey = `gen_ai.prompt.${index}.tool_call_id`
      return [true, attrs[toolCallIdKey] ?? '']
    }
    return [false, '']
  }

  /** Extract tool calls from assistant message attributes. */
  private getAssistantToolCalls(index: number, attrs: Record<string, any>): ToolCallContent[] {
    const toolCalls: ToolCallContent[] = []
    let toolIdx = 0

    for (;;) {
      const nameKey = `gen_ai.completion.${index}.tool_calls.${toolIdx}.name`
      const argsKey = `gen_ai.completion.${index}.tool_calls.${toolIdx}.arguments`
      const idKey = `gen_ai.completion.${index}.tool_calls.${toolIdx}.id`

      const toolName = attrs[nameKey]
      if (!toolName) {
        break
      }

      const argsStr = attrs[argsKey] ?? '{}'
      const toolCallId = attrs[idKey] ?? ''

      let argumentsValue: Record<string, any>
      try {
        argumentsValue = argsStr ? JSON.parse(argsStr) : {}
      } catch {
        argumentsValue = {}
      }

      toolCalls.push(new ToolCallContent({ name: toolName, arguments: argumentsValue, toolCallId }))
      toolIdx += 1
    }

    return toolCalls
  }

  /** Extract user prompt from agent invocation input messages. */
  private extractUserPromptFromInput(inputMessages: Record<string, any>[]): string | null {
    if (inputMessages.length === 0) {
      return null
    }

    const msg = inputMessages[inputMessages.length - 1]!
    const content = msg.content ?? ''
    if (typeof content === 'string') {
      const parsed = this.safeJsonParse(content)
      if (isDict(parsed) && 'inputs' in parsed) {
        const inputs = parsed.inputs
        if (isDict(inputs) && 'messages' in inputs) {
          const messages = inputs.messages
          return this.getLastMessageText(messages)
        }
      }
    }
    return null
  }

  /**
   * Extract agent response from agent invocation output messages.
   *
   * Handles multiple LangChain output formats:
   * 1. {"outputs": {"messages": [...]}} — LangGraph state with messages list
   * 2. {"outputs": {"lc": 1, "kwargs": {"content": "..."}}} — single LC object
   * 3. {"outputs": [{"lc": 1, "kwargs": {"content": "..."}}]} — list of LC objects
   * 4. {"output": "..."} / {"output": {"kwargs": {"content": "..."}}} — singular key
   */
  private extractAgentResponseFromOutput(outputMessages: Record<string, any>[]): string | null {
    if (outputMessages.length === 0) {
      return null
    }

    const msg = outputMessages[outputMessages.length - 1]!
    const content = msg.content ?? ''
    if (typeof content !== 'string') {
      return null
    }

    const parsed = this.safeJsonParse(content)
    if (!isDict(parsed)) {
      return null
    }

    // Try "outputs" key first, then "output"
    for (const key of ['outputs', 'output']) {
      if (!(key in parsed)) {
        continue
      }
      const value = parsed[key]

      // Direct string
      if (typeof value === 'string' && value) {
        return value
      }

      // Dict with messages list: {"messages": [...]}
      if (isDict(value) && 'messages' in value) {
        const text = this.getLastMessageText(value.messages)
        if (text) {
          return text
        }
      }

      // Single LC object: {"lc": 1, "kwargs": {"content": "..."}}
      if (isDict(value) && 'kwargs' in value) {
        const text = this.getLcTextContent(value)
        if (text) {
          return text
        }
      }

      // List of LC objects: [{"lc": 1, "kwargs": {"content": "..."}}]
      if (Array.isArray(value) && value.length > 0) {
        const text = this.getLastMessageText(value)
        if (text) {
          return text
        }
      }
    }

    return null
  }

  /**
   * Extract text content from a LangChain serialized object.
   *
   * Format: {"lc": 1, "type": "constructor", "id": [...], "kwargs": {"content": "..."}}
   * Content can be a string or a list of content blocks.
   */
  private getLcTextContent(lcObj: Record<string, any>): string | null {
    const kwargs = lcObj.kwargs ?? {}
    if (!isDict(kwargs)) {
      return null
    }
    const content = kwargs.content
    if (typeof content === 'string' && content) {
      return content
    }
    if (Array.isArray(content)) {
      for (const item of content) {
        if (isDict(item) && 'text' in item) {
          return item.text
        }
      }
    }
    return null
  }

  /**
   * Extract text from the last message in a LangGraph state messages list.
   *
   * Searches backward through messages to find the last one with non-empty text content.
   * Skips tool messages (type="tool") since they aren't agent responses.
   */
  private getLastMessageText(messages: any): string | null {
    if (!messages || (Array.isArray(messages) && messages.length === 0)) {
      return null
    }

    // Search backward for last message with non-empty content
    for (const msg of [...(messages as any[])].reverse()) {
      const text = this.extractMessageText(msg)
      if (text) {
        return text
      }
    }

    return null
  }

  /** Extract text content from a single message. */
  private extractMessageText(msg: any): string | null {
    if (isDict(msg)) {
      // Skip tool messages — they aren't agent responses
      if (isDict(msg.kwargs) && msg.kwargs.type === 'tool') {
        return null
      }

      if ('kwargs' in msg) {
        const kwargs = msg.kwargs
        if (isDict(kwargs) && 'content' in kwargs) {
          const content = kwargs.content
          if (Array.isArray(content)) {
            for (const item of content) {
              if (isDict(item) && 'text' in item) {
                return item.text
              }
            }
          }
          return content
        }
      }
      if ('content' in msg) {
        return msg.content
      }
    } else if (Array.isArray(msg)) {
      return msg.length > 0 ? msg[msg.length - 1] : null
    } else if (typeof msg === 'string') {
      return msg
    }

    return null
  }
}

function isDict(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
