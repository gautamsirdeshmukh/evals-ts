/**
 * OpenInferenceSessionMapper - Maps OpenInference LangChain traces to Session format.
 *
 * Handles traces with scope: openinference.instrumentation.langchain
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
import { SCOPE_OPENINFERENCE } from './constants.js'
import { normalizeToFlatSpans, type NormalizedSpan, type SessionMapper } from './session-mapper.js'

/**
 * Parse a Python literal (e.g. `{'city': 'Alaska'}`) the way `ast.literal_eval` would.
 *
 * OpenInference sometimes serializes `input.value` as a Python repr (single-quoted)
 * rather than JSON. We convert the safe subset (dicts, lists, strings, numbers,
 * True/False/None) to JSON and parse. Returns undefined on failure so callers can
 * fall through, mirroring Python's `(ValueError, SyntaxError)` handling.
 */
function pythonLiteralEval(source: string): any {
  const jsonish = pythonLiteralToJson(source)
  return JSON.parse(jsonish)
}

function pythonLiteralToJson(source: string): string {
  let result = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    if (ch === "'" || ch === '"') {
      // Consume a string literal, converting single-quoted to double-quoted JSON.
      const quote = ch
      i += 1
      let value = ''
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          value += source[i]! + (source[i + 1] ?? '')
          i += 2
          continue
        }
        value += source[i]!
        i += 1
      }
      i += 1 // skip closing quote
      result += JSON.stringify(value)
      continue
    }
    // Convert Python constants to JSON constants at token boundaries.
    if (/[A-Za-z_]/.test(ch)) {
      let word = ''
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) {
        word += source[i]!
        i += 1
      }
      if (word === 'True') result += 'true'
      else if (word === 'False') result += 'false'
      else if (word === 'None') result += 'null'
      else throw new SyntaxError(`Unsupported Python literal token: ${word}`)
      continue
    }
    result += ch
    i += 1
  }
  return result
}

/**
 * Maps OpenInference LangChain traces to Session format.
 *
 * This mapper handles traces produced by the openinference-instrumentation-langchain library.
 * It identifies span types using:
 * - Inference spans: openinference.span.kind == "LLM"
 * - Tool execution spans: openinference.span.kind == "TOOL"
 * - Agent invocation spans: openinference.span.kind == "CHAIN" (name=LangGraph) or "AGENT"
 */
export class OpenInferenceSessionMapper implements SessionMapper<any> {
  // Track tools per trace (tools appear in LLM spans, not agent spans)
  private traceToolsMap = new Map<string, Map<string, ToolConfig>>()
  // Track system prompts per trace
  private traceSystemPromptMap = new Map<string, string>()
  // Cache: span_id -> [input_messages, output_messages] from getMessagesFromSpanEvents
  // Avoids re-parsing span_events body during detection and again during conversion.
  private spanMessagesCache = new Map<string, [Record<string, any>[], Record<string, any>[]]>()
  // Cache: span_id -> parsed output body from parseAdotOutput
  private adotOutputCache = new Map<string, any>()

  /**
   * Map OpenInference LangChain spans to Session format.
   *
   * @param data - Trace data in various formats (flat list, grouped by trace_id, list of trace objects)
   * @param sessionId - Session identifier
   * @returns Session object ready for evaluation
   */
  mapToSession(data: any, sessionId: string): Session {
    // Reset state for new mapping
    this.traceToolsMap = new Map()
    this.traceSystemPromptMap = new Map()
    this.spanMessagesCache = new Map()
    this.adotOutputCache = new Map()

    // Normalize input to flat spans
    const spans = normalizeToFlatSpans(data)

    // Filter to only spans from this scope
    const openinferenceSpans = spans.filter((s) => this.getScopeName(s) === SCOPE_OPENINFERENCE)

    // Group spans by trace_id
    const grouped = new Map<string, NormalizedSpan[]>()
    for (const span of openinferenceSpans) {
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

  /** Build a Trace from spans with the same trace_id. */
  private buildTrace(traceId: string, spans: NormalizedSpan[], sessionId: string): Trace {
    let convertedSpans: Span[] = []

    for (const span of spans) {
      try {
        if (this.isInferenceSpan(span)) {
          const inferenceSpan = this.convertInferenceSpan(span, sessionId)
          if (inferenceSpan && inferenceSpan.messages.length > 0) {
            convertedSpans.push(inferenceSpan)
          }
        } else if (this.isToolExecutionSpan(span)) {
          const toolSpan = this.convertToolExecutionSpan(span, sessionId)
          if (toolSpan) {
            convertedSpans.push(toolSpan)
          }
        } else if (this.isAgentInvocationSpan(span)) {
          const agentSpan = this.convertAgentInvocationSpan(span, sessionId)
          if (agentSpan) {
            convertedSpans.push(agentSpan)
          }
        }
      } catch {
        // Failed to convert span; skip it.
      }
    }

    // In multi-agent LangGraph systems, each nested sub-graph produces its own
    // LangGraph CHAIN span. Keep only the last one (root graph finishes last).
    const agentSpans = convertedSpans.filter((s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan)
    if (agentSpans.length > 1) {
      const root = agentSpans[agentSpans.length - 1]!
      convertedSpans = convertedSpans.filter((s) => !(s instanceof AgentInvocationSpan) || s === root)
    }

    // If no tools found from attributes (common in ADOT), collect from converted tool spans
    let traceTools = this.traceToolsMap.get(traceId) ?? new Map<string, ToolConfig>()
    if (traceTools.size === 0) {
      traceTools = OpenInferenceSessionMapper.collectToolsFromSpans(convertedSpans)
    }

    // Back-fill available_tools into agent spans that don't have them yet
    if (traceTools.size > 0) {
      const toolsList = [...traceTools.values()].sort((a, b) => a.name.localeCompare(b.name))
      for (const converted of convertedSpans) {
        if (converted instanceof AgentInvocationSpan && converted.availableTools.length === 0) {
          converted.availableTools = toolsList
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
   * 1. Live instrumentation: openinference.span.kind == "LLM"
   * 2. ADOT body: output contains "generations" key (LLMResult format)
   */
  isInferenceSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    if (attrs['openinference.span.kind'] === 'LLM') {
      return true
    }

    // ADOT fallback: LLM calls produce LLMResult with "generations" key
    const outParsed = this.parseAdotOutput(span)
    if (isDict(outParsed) && 'generations' in outParsed) {
      return true
    }

    return false
  }

  /**
   * Check if span is a tool execution span.
   *
   * Detection:
   * 1. Live instrumentation: openinference.span.kind == "TOOL"
   * 2. ADOT body: output has "type": "tool" (tool result message),
   *    excluding tool_call_with_context wrappers
   */
  isToolExecutionSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    if (attrs['openinference.span.kind'] === 'TOOL') {
      return true
    }

    // ADOT fallback: tool results have "type": "tool" in output
    const outParsed = this.parseAdotOutput(span)
    if (isDict(outParsed) && outParsed.type === 'tool') {
      // Skip tool_call_with_context wrappers (graph-level duplicates)
      const [inputMessages] = this.getMessagesFromSpanEvents(span)
      if (inputMessages.length > 0) {
        const inContent = inputMessages[0]!.content ?? ''
        const inParsed = typeof inContent === 'string' ? this.safeJsonParse(inContent) : inContent
        if (isDict(inParsed) && inParsed.__type === 'tool_call_with_context') {
          return false
        }
      }
      return true
    }

    return false
  }

  /**
   * Check if span is an agent invocation span.
   *
   * Detection:
   * 1. Live instrumentation: CHAIN + name=LangGraph
   * 2. ADOT body: root LangGraph graph node — input has "messages" without
   *    "remaining_steps" (intermediate nodes always have "remaining_steps"),
   *    and output has "messages".
   */
  isAgentInvocationSpan(span: NormalizedSpan): boolean {
    const attrs = span.attributes ?? {}
    const spanKind = attrs['openinference.span.kind'] ?? ''
    const spanName = span.name ?? ''
    if (spanKind === 'CHAIN' && spanName === 'LangGraph') {
      return true
    }

    // ADOT fallback: root LangGraph node has messages in/out but no remaining_steps.
    // Intermediate agent nodes (from create_react_agent) always include
    // "remaining_steps" in input — the root graph invocation does not.
    const [inputMessages] = this.getMessagesFromSpanEvents(span)
    if (inputMessages.length > 0) {
      const inContent = inputMessages[0]!.content ?? ''
      const inParsed = typeof inContent === 'string' ? this.safeJsonParse(inContent) : inContent
      if (isDict(inParsed) && 'messages' in inParsed && !('remaining_steps' in inParsed)) {
        const outParsed = this.parseAdotOutput(span)
        if (isDict(outParsed) && 'messages' in outParsed) {
          return true
        }
      }
    }

    return false
  }

  // =========================================================================
  // Span Conversion
  // =========================================================================

  /** Convert OTEL span to InferenceSpan. */
  private convertInferenceSpan(span: NormalizedSpan, sessionId: string): InferenceSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}
    const traceId = span.trace_id ?? ''

    const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

    // Extract user message
    const [userContents, systemPrompt] = this.extractUserContents(inputMessages, span)
    if (userContents.length === 0) {
      // No user contents for span.
      return null
    }

    const userMessage = new UserMessage({ content: userContents })

    // Track system prompt
    if (systemPrompt) {
      this.traceSystemPromptMap.set(traceId, systemPrompt)
    }

    // Extract assistant message
    const assistantContents = this.extractAssistantContents(outputMessages, span)
    if (assistantContents.length === 0) {
      // No assistant contents for span.
      return null
    }

    // Skip spans where assistant only has empty text (no tool calls) —
    // these are LangGraph internal re-invocations with no useful content.
    if (assistantContents.every((c) => c instanceof TextContent && !c.text)) {
      return null
    }

    const assistantMessage = new AssistantMessage({ content: assistantContents })

    // Extract tool schemas
    const tools = this.extractToolsFromAttributes(attrs)
    const traceTools = this.traceToolsMap.get(traceId) ?? new Map<string, ToolConfig>()
    for (const t of tools) {
      traceTools.set(t.name, t)
    }
    this.traceToolsMap.set(traceId, traceTools)

    return new InferenceSpan({ spanInfo, messages: [userMessage, assistantMessage], metadata: {} })
  }

  /** Convert OTEL span to ToolExecutionSpan. */
  private convertToolExecutionSpan(span: NormalizedSpan, sessionId: string): ToolExecutionSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const attrs = span.attributes ?? {}

    let toolName: string | null = null
    let toolParameters: Record<string, any> | null = null
    let toolOutputContent: string | null = null
    let toolCallId: string | null = null
    let toolStatus: string | null = null

    // Try live format first (attributes)
    toolName = attrs['tool.name'] ?? null
    if (!toolName) {
      const spanName = span.name ?? ''
      // ADOT synthetic spans use the scope name as span name — skip it
      if (spanName && spanName !== SCOPE_OPENINFERENCE) {
        toolName = spanName
      }
    }

    // Get input from attributes
    const inputValue = attrs['input.value']
    if (inputValue) {
      if (isDict(inputValue)) {
        toolParameters = inputValue
      } else if (typeof inputValue === 'string') {
        try {
          toolParameters = JSON.parse(inputValue)
        } catch {
          try {
            const parsed = pythonLiteralEval(inputValue)
            toolParameters = isDict(parsed) ? parsed : {}
          } catch {
            toolParameters = {}
          }
        }
      }
    }

    // Get output from attributes
    const outputValue = attrs['output.value']
    if (outputValue) {
      if (typeof outputValue === 'string') {
        try {
          const parsed = JSON.parse(outputValue)
          toolOutputContent = parsed.content ?? pythonStr(parsed)
          toolCallId = parsed.tool_call_id ?? null
          toolStatus = parsed.status ?? 'success'
        } catch {
          toolOutputContent = outputValue
        }
      } else if (isDict(outputValue)) {
        toolOutputContent = outputValue.content ?? pythonStr(outputValue)
      }
    }

    // Fallback to span_events format (CloudWatch/ADOT)
    if (!toolName || toolParameters === null || toolOutputContent === null) {
      const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

      // Extract tool parameters from input
      if (inputMessages.length > 0 && toolParameters === null) {
        const inputMsg = inputMessages[inputMessages.length - 1]!
        if (inputMsg.role === 'user') {
          const contentStr = inputMsg.content ?? ''
          if (typeof contentStr === 'string') {
            try {
              toolParameters = JSON.parse(contentStr)
            } catch {
              try {
                const parsed = pythonLiteralEval(contentStr)
                toolParameters = isDict(parsed) ? parsed : null
              } catch {
                // ignore
              }
            }
          }
        }
      }

      // Extract tool result from output
      if (outputMessages.length > 0 && toolOutputContent === null) {
        const outputMsg = outputMessages[outputMessages.length - 1]!
        if (outputMsg.role === 'assistant') {
          const contentStr = outputMsg.content ?? ''
          if (typeof contentStr === 'string') {
            try {
              const toolData = JSON.parse(contentStr)
              toolOutputContent = toolData.content ?? null
              toolCallId = toolCallId ?? toolData.tool_call_id ?? null
              toolStatus = toolData.status ?? null
              // Always prefer tool name from output data (ADOT spans
              // lack tool.name attribute)
              toolName = toolData.name ?? toolName
            } catch {
              // ignore
            }
          }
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
      error: toolStatus === 'success' ? null : toolStatus,
      toolCallId,
    })

    return new ToolExecutionSpan({ spanInfo, toolCall, toolResult, metadata: {} })
  }

  /** Convert OTEL span to AgentInvocationSpan. */
  private convertAgentInvocationSpan(span: NormalizedSpan, sessionId: string): AgentInvocationSpan | null {
    const spanInfo = this.createSpanInfo(span, sessionId)
    const traceId = span.trace_id ?? ''

    const [inputMessages, outputMessages] = this.getMessagesFromSpanEvents(span)

    const userPrompt = this.extractUserPrompt(inputMessages, span)
    const agentResponse = this.extractAgentResponse(outputMessages, span)

    if (!userPrompt) {
      // No user_prompt for agent span.
      return null
    }

    if (!agentResponse) {
      // No agent_response for agent span.
      return null
    }

    const traceTools = this.traceToolsMap.get(traceId) ?? new Map<string, ToolConfig>()
    const availableTools = [...traceTools.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))

    return new AgentInvocationSpan({
      spanInfo,
      userPrompt,
      agentResponse,
      availableTools,
      metadata: {},
    })
  }

  // =========================================================================
  // Helper Methods
  // =========================================================================

  /** Collect tool configs from ToolExecutionSpans by name. */
  private static collectToolsFromSpans(convertedSpans: Span[]): Map<string, ToolConfig> {
    const tools = new Map<string, ToolConfig>()
    for (const span of convertedSpans) {
      if (span instanceof ToolExecutionSpan) {
        const name = span.toolCall.name
        if (name && !tools.has(name)) {
          tools.set(name, new ToolConfig({ name, description: null, parameters: null }))
        }
      }
    }
    return tools
  }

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

  /**
   * Parse the output content from the first ADOT body message.
   *
   * Returns the parsed JSON object or raw string, or null if no body found.
   * Result is cached per span_id to avoid re-parsing across detection methods.
   */
  private parseAdotOutput(span: NormalizedSpan): any {
    const spanId = span.span_id ?? ''
    if (this.adotOutputCache.has(spanId)) {
      return this.adotOutputCache.get(spanId)
    }

    const [, outputMessages] = this.getMessagesFromSpanEvents(span)
    let result: any
    if (outputMessages.length === 0) {
      result = null
    } else {
      const outContent = outputMessages[0]!.content ?? ''
      result = typeof outContent === 'string' ? this.safeJsonParse(outContent) : outContent
    }

    if (spanId) {
      this.adotOutputCache.set(spanId, result)
    }
    return result
  }

  /**
   * Extract input and output messages from span events or attributes.
   *
   * Handles two formats:
   * 1. CloudWatch/ADOT: span_events[].body.input/output.messages
   * 2. Live instrumentation: attributes.input.value / output.value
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
    // Try span_events first (CloudWatch/ADOT format)
    const spanEvents = span.span_events ?? []
    for (const event of spanEvents) {
      const eventName = event.event_name ?? ''
      if (eventName === SCOPE_OPENINFERENCE) {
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

    // Fallback: try attributes (live instrumentation format)
    const attrs = span.attributes ?? {}
    let inputMessages: Record<string, any>[] = []
    let outputMessages: Record<string, any>[] = []

    // Parse input.value
    const inputValue = attrs['input.value']
    if (inputValue) {
      try {
        const parsed = typeof inputValue === 'string' ? JSON.parse(inputValue) : inputValue
        if (isDict(parsed)) {
          // Format: {"messages": [...]}
          inputMessages = [{ content: JSON.stringify(parsed), role: 'user' }]
        }
      } catch {
        // ignore
      }
    }

    // Parse output.value
    const outputValue = attrs['output.value']
    if (outputValue) {
      try {
        const parsed = typeof outputValue === 'string' ? JSON.parse(outputValue) : outputValue
        outputMessages = [
          {
            content: isDict(parsed) || Array.isArray(parsed) ? JSON.stringify(parsed) : pythonStr(parsed),
            role: 'assistant',
          },
        ]
      } catch {
        // ignore
      }
    }

    return [inputMessages, outputMessages]
  }

  /** Extract tool definitions from llm.tools.*.tool.json_schema attributes. */
  private extractToolsFromAttributes(attrs: Record<string, any>): ToolConfig[] {
    const tools: ToolConfig[] = []

    for (const [key, value] of Object.entries(attrs)) {
      if (key.startsWith('llm.tools.') && key.endsWith('.tool.json_schema')) {
        try {
          const toolInfo = typeof value === 'string' ? JSON.parse(value) : value
          tools.push(
            new ToolConfig({
              name: toolInfo.name,
              description: toolInfo.description ?? null,
              parameters: toolInfo.input_schema ?? null,
            }),
          )
        } catch {
          // ignore malformed tool schema
        }
      }
    }

    return tools.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  }

  /**
   * Extract user contents from input messages or attributes.
   *
   * Tries three strategies in order:
   * 1. Live attributes (llm.input_messages.*)
   * 2. ADOT structured messages (body with LangChain serialized messages)
   * 3. Raw content fallback
   */
  private extractUserContents(
    inputMessages: Record<string, any>[],
    span: NormalizedSpan,
  ): [(TextContent | ToolResultContent)[], string | null] {
    const attrs = span.attributes ?? {}

    // Strategy 1: live attributes
    const [results1, systemPrompt1] = this.extractUserFromLiveAttrs(attrs)
    if (results1.length > 0) {
      return [results1, systemPrompt1]
    }

    // Strategy 2: ADOT structured messages
    const [results2, systemPrompt2] = this.extractUserFromStructuredMessages(inputMessages)
    if (results2.length > 0) {
      return [results2, systemPrompt2]
    }

    // Strategy 3: raw content fallback
    const results3 = this.extractUserFromRawContent(inputMessages)
    return [results3, null]
  }

  /** Extract user content from llm.input_messages.* attributes (live instrumentation). */
  private extractUserFromLiveAttrs(attrs: Record<string, any>): [(TextContent | ToolResultContent)[], string | null] {
    const results: (TextContent | ToolResultContent)[] = []
    let systemPrompt: string | null = null
    let idx = 0
    for (;;) {
      const role = attrs[`llm.input_messages.${idx}.message.role`]
      if (role === null || role === undefined) {
        break
      }
      const content = attrs[`llm.input_messages.${idx}.message.content`]
      if (role === 'system' && content) {
        systemPrompt = content
      } else if (role === 'user' && content) {
        results.push(new TextContent({ text: content }))
        return [results, systemPrompt]
      }
      idx += 1
    }
    return [results, systemPrompt]
  }

  /** Extract user content from ADOT structured messages (LangChain serialized format). */
  private extractUserFromStructuredMessages(
    inputMessages: Record<string, any>[],
  ): [(TextContent | ToolResultContent)[], string | null] {
    const results: (TextContent | ToolResultContent)[] = []
    let systemPrompt: string | null = null

    let structuredMessages: any = null
    for (const msg of inputMessages) {
      if (msg.role !== 'user') {
        continue
      }
      try {
        const contentJson = JSON.parse(msg.content ?? '')
        if ('messages' in contentJson) {
          structuredMessages = contentJson.messages
          break
        }
      } catch {
        // ignore
      }
    }

    if (!structuredMessages) {
      return [results, systemPrompt]
    }

    // Handle nested list (e.g. [[msg1, msg2]])
    if (Array.isArray(structuredMessages) && structuredMessages.length > 0 && Array.isArray(structuredMessages[0])) {
      structuredMessages = structuredMessages[0]
    }

    for (const item of structuredMessages) {
      if (!isDict(item)) {
        continue
      }
      const kwargs = item.kwargs ?? {}
      const dataType = kwargs.type

      if (dataType === 'human') {
        results.push(new TextContent({ text: kwargs.content ?? '' }))
      } else if (dataType === 'tool') {
        const status = kwargs.status
        results.push(
          new ToolResultContent({
            content: kwargs.content ?? '',
            toolCallId: kwargs.tool_call_id ?? null,
            error: status === 'success' ? null : status,
          }),
        )
      } else if (dataType === 'system') {
        systemPrompt = kwargs.content ?? null
      }
    }

    return [results, systemPrompt]
  }

  /** Extract user content from raw message content (fallback). */
  private extractUserFromRawContent(inputMessages: Record<string, any>[]): (TextContent | ToolResultContent)[] {
    const results: (TextContent | ToolResultContent)[] = []
    for (const msg of inputMessages) {
      if (msg.role !== 'user') {
        continue
      }
      const content = msg.content ?? ''
      try {
        const parsed = JSON.parse(content)
        if (isDict(parsed) && 'messages' in parsed) {
          for (const m of parsed.messages ?? []) {
            if (isDict(m)) {
              const c = m.content ?? ''
              if (c) {
                results.push(new TextContent({ text: c }))
                break
              }
            }
          }
        } else {
          results.push(new TextContent({ text: content }))
        }
      } catch {
        results.push(new TextContent({ text: content }))
      }
      break
    }
    return results
  }

  /**
   * Extract assistant contents from output messages or attributes.
   *
   * Tries three strategies in order:
   * 1. Live attributes (llm.output_messages.*)
   * 2. ADOT generations format (LLMResult with generations key)
   * 3. Raw content fallback
   */
  private extractAssistantContents(
    outputMessages: Record<string, any>[],
    span: NormalizedSpan,
  ): (TextContent | ToolCallContent)[] {
    const attrs = span.attributes ?? {}

    // Strategy 1: live attributes
    const results1 = this.extractAssistantFromLiveAttrs(attrs)
    if (results1.length > 0) {
      return results1
    }

    // Strategy 2: ADOT generations format
    const results2 = OpenInferenceSessionMapper.extractAssistantFromGenerations(outputMessages)
    if (results2.length > 0) {
      return results2
    }

    // Strategy 3: raw content fallback
    return OpenInferenceSessionMapper.extractAssistantFromRawContent(outputMessages)
  }

  /** Extract assistant content from llm.output_messages.* attributes (live instrumentation). */
  private extractAssistantFromLiveAttrs(attrs: Record<string, any>): (TextContent | ToolCallContent)[] {
    const results: (TextContent | ToolCallContent)[] = []

    const assistantContent = attrs['llm.output_messages.0.message.content']
    if (!assistantContent) {
      return results
    }

    results.push(new TextContent({ text: assistantContent }))

    // Extract tool calls from attributes
    let toolIdx = 0
    for (;;) {
      const toolName = attrs[`llm.output_messages.0.message.tool_calls.${toolIdx}.tool_call.function.name`]
      if (!toolName) {
        break
      }
      const toolArgsStr =
        attrs[`llm.output_messages.0.message.tool_calls.${toolIdx}.tool_call.function.arguments`] ?? '{}'
      const toolId = attrs[`llm.output_messages.0.message.tool_calls.${toolIdx}.tool_call.id`] ?? null
      let toolArgs: Record<string, any>
      try {
        toolArgs = typeof toolArgsStr === 'string' ? JSON.parse(toolArgsStr) : toolArgsStr
      } catch {
        toolArgs = {}
      }
      results.push(new ToolCallContent({ name: toolName, arguments: toolArgs, toolCallId: toolId }))
      toolIdx += 1
    }

    return results
  }

  /** Extract assistant content from ADOT generations format (LLMResult). */
  private static extractAssistantFromGenerations(
    outputMessages: Record<string, any>[],
  ): (TextContent | ToolCallContent)[] {
    const results: (TextContent | ToolCallContent)[] = []
    for (const msg of outputMessages) {
      if (msg.role !== 'assistant') {
        continue
      }

      let contentStr = msg.content ?? ''
      if (typeof contentStr !== 'string') {
        contentStr = JSON.stringify(contentStr)
      }

      try {
        const gen = JSON.parse(contentStr)
        if (!('generations' in gen)) {
          continue
        }
        const genItem = gen.generations[0][0]
        results.push(new TextContent({ text: genItem.text ?? '' }))

        const kwargs = genItem.message?.kwargs ?? {}
        for (const call of kwargs.tool_calls ?? []) {
          results.push(
            new ToolCallContent({
              name: call.name ?? '',
              arguments: call.args ?? {},
              toolCallId: call.id ?? null,
            }),
          )
        }
        return results
      } catch {
        // ignore
      }
    }

    return results
  }

  /** Extract assistant content from raw message content (fallback). */
  private static extractAssistantFromRawContent(
    outputMessages: Record<string, any>[],
  ): (TextContent | ToolCallContent)[] {
    const results: (TextContent | ToolCallContent)[] = []
    for (const msg of outputMessages) {
      if (msg.role === 'assistant') {
        const contentStr = msg.content ?? ''
        if (typeof contentStr === 'string') {
          results.push(new TextContent({ text: contentStr }))
        }
      }
    }
    return results
  }

  /** Extract user prompt from agent invocation input. */
  private extractUserPrompt(inputMessages: Record<string, any>[], _span: NormalizedSpan): string | null {
    for (const msg of inputMessages) {
      if (msg.role !== 'user') {
        continue
      }

      const contentStr = msg.content ?? ''
      if (typeof contentStr !== 'string') {
        continue
      }

      try {
        const j = JSON.parse(contentStr)
        if ('messages' in j) {
          const messages = j.messages
          for (const item of messages) {
            if (isDict(item)) {
              const kwargs = item.kwargs ?? {}
              if (kwargs.type === 'human') {
                return kwargs.content ?? ''
              }
              if (item.type === 'human') {
                return item.content ?? ''
              }
              if (item.role === 'user') {
                return item.content ?? ''
              }
            }
          }
        }
      } catch {
        return contentStr
      }
    }

    return null
  }

  /** Extract agent response from agent invocation output. */
  private extractAgentResponse(outputMessages: Record<string, any>[], _span: NormalizedSpan): string | null {
    for (const msg of outputMessages) {
      if (msg.role !== 'assistant') {
        continue
      }

      let contentStr = msg.content ?? ''
      if (typeof contentStr !== 'string') {
        contentStr = JSON.stringify(contentStr)
      }

      try {
        const j = JSON.parse(contentStr)

        // ADOT: supervisor finish decision has "final_answer" key
        if (isDict(j) && 'final_answer' in j) {
          const answer = j.final_answer
          if (answer) {
            return answer
          }
        }

        // Check for messages structure
        if ('messages' in j) {
          const messages = j.messages
          if (Array.isArray(messages)) {
            // Iterate backwards to find last AI message with non-empty content
            for (const item of [...messages].reverse()) {
              if (isDict(item)) {
                const kwargs = 'kwargs' in item ? item.kwargs : item
                if (item.type === 'ai' || kwargs.type === 'ai') {
                  const content = kwargs.content ?? ''
                  if (content) {
                    return content
                  }
                }
              }
            }
          }
        }

        // Check for generations structure
        if ('generations' in j) {
          return j.generations[0][0].text ?? ''
        }
      } catch {
        // ignore
      }
    }

    return null
  }
}

function isDict(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Coerce a value to a string the way Python's `str()` would (for dict fallbacks). */
function pythonStr(value: unknown): string {
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  return pythonRepr(value)
}

function pythonRepr(value: unknown): string {
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'string') return `'${value}'`
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => pythonRepr(item)).join(', ')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, val]) => `${pythonRepr(key)}: ${pythonRepr(val)}`,
    )
    return `{${entries.join(', ')}}`
  }
  return String(value)
}
