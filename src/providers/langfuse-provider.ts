/** Langfuse trace provider for retrieving agent traces from Langfuse. */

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
import type { TaskOutput } from '../types/evaluation.js'
import { ProviderError, SessionNotFoundError, TraceProviderError } from './exceptions.js'
import { TraceProvider } from './trace-provider.js'

const PAGE_SIZE = 100
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_RETRIES = 3

/** A paginated Langfuse API response page. */
export interface LangfusePage<T = any> {
  data: T[]
  totalPages: number
}

/**
 * Minimal Langfuse client surface used by {@link LangfuseProvider}.
 *
 * Mirrors the two paginated Langfuse endpoints the Python provider calls
 * (`client.api.trace.list` and `client.api.observations.get_many`). Tests inject
 * a mock; when omitted, the provider builds an HTTP-backed client.
 */
export interface LangfuseClient {
  listTraces(sessionId: string, page: number, limit: number): Promise<LangfusePage>
  listObservations(traceId: string, page: number, limit: number): Promise<LangfusePage>
}

export interface LangfuseProviderOptions {
  publicKey?: string
  secretKey?: string
  host?: string
  /** Request timeout in milliseconds. Python's `timeout` is in seconds. */
  timeoutMs?: number
  /** Injectable client. When omitted, an HTTP client is built from credentials. */
  client?: LangfuseClient
}

/**
 * Retrieves agent trace data from Langfuse for evaluation.
 *
 * Fetches traces and observations via the Langfuse API, converts Langfuse
 * observations to typed evals spans, and returns Session objects ready for
 * the evaluation pipeline.
 */
export class LangfuseProvider extends TraceProvider {
  private readonly client: LangfuseClient

  /**
   * Initialize the Langfuse provider.
   *
   * Credentials can be passed directly or read from environment variables
   * (LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_HOST).
   *
   * @throws ProviderError If no public key or secret key can be resolved.
   */
  constructor(options: LangfuseProviderOptions = {}) {
    super()
    if (options.client) {
      this.client = options.client
      return
    }

    const resolvedPublicKey = options.publicKey ?? process.env.LANGFUSE_PUBLIC_KEY
    const resolvedSecretKey = options.secretKey ?? process.env.LANGFUSE_SECRET_KEY
    const resolvedHost = options.host ?? process.env.LANGFUSE_HOST ?? 'https://us.cloud.langfuse.com'

    if (!resolvedPublicKey || !resolvedSecretKey) {
      throw new ProviderError(
        'Langfuse credentials required. Provide public_key/secret_key or set ' +
          'LANGFUSE_PUBLIC_KEY/LANGFUSE_SECRET_KEY environment variables.',
      )
    }

    this.client = new LangfuseHttpClient(
      resolvedPublicKey,
      resolvedSecretKey,
      resolvedHost,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    )
  }

  /** Fetch all traces for a session and return evaluation data. */
  override async getEvaluationData(sessionId: string): Promise<TaskOutput> {
    let allTraces: any[]
    try {
      allTraces = await this.fetchTracesForSession(sessionId)
    } catch (error) {
      if (error instanceof TraceProviderError) {
        throw error
      }
      throw new ProviderError(`Langfuse: failed to fetch traces for session '${sessionId}': ${errorMessage(error)}`)
    }

    if (allTraces.length === 0) {
      throw new SessionNotFoundError(`Langfuse: no traces found for session_id='${sessionId}'`)
    }

    const session = await this.buildSession(sessionId, allTraces)

    if (session.traces.length === 0) {
      throw new SessionNotFoundError(
        `Langfuse: traces found for session_id='${sessionId}' but none contained convertible observations`,
      )
    }

    const output = this.extractOutput(session)

    return { output, trajectory: session }
  }

  // --- Internal: fetching ---

  /** Fetch all pages from a paginated Langfuse API endpoint. */
  private async fetchAllPages(fetchFn: (page: number, limit: number) => Promise<LangfusePage>): Promise<any[]> {
    const allItems: any[] = []
    let page = 1
    for (;;) {
      const response = await this.callWithRetry(() => fetchFn(page, PAGE_SIZE))
      allItems.push(...response.data)
      if (page >= response.totalPages) {
        break
      }
      page += 1
    }
    return allItems
  }

  /** Call a Langfuse API function with retry on ReadTimeout. */
  private async callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      try {
        return await fn()
      } catch (error) {
        lastError = error
        const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : ''
        if (!['AbortError', 'TimeoutError', 'ReadTimeout'].includes(name) || attempt === MAX_RETRIES - 1) {
          throw error
        }
      }
    }
    throw lastError
  }

  /** Fetch all trace metadata for a session, handling pagination. */
  private fetchTracesForSession(sessionId: string): Promise<any[]> {
    return this.fetchAllPages((page, limit) => this.client.listTraces(sessionId, page, limit))
  }

  /** Fetch all observations for a trace, handling pagination. */
  private fetchObservations(traceId: string): Promise<any[]> {
    return this.fetchAllPages((page, limit) => this.client.listObservations(traceId, page, limit))
  }

  // --- Internal: building Session ---

  /**
   * Fetch observations for each Langfuse trace and assemble a Session.
   *
   * For each trace, fetches all observations via the Langfuse API,
   * converts them to typed spans, and groups them into Trace objects.
   * Traces with no convertible observations are excluded.
   */
  private async buildSession(sessionId: string, langfuseTraces: any[]): Promise<Session> {
    const traces: Trace[] = []
    for (const lfTrace of langfuseTraces) {
      const observations = await this.fetchObservations(lfTrace.id)
      const spans = this.convertObservations(observations, sessionId)
      if (spans.length > 0) {
        traces.push(new Trace({ traceId: lfTrace.id, sessionId, spans }))
      }
    }
    return new Session({ sessionId, traces })
  }

  /**
   * Convert Langfuse observations to typed spans, skipping unconvertible ones.
   *
   * Each observation is routed through convertObservation based on its type
   * and name. Observations that fail conversion are logged and skipped.
   */
  private convertObservations(observations: any[], sessionId: string): Span[] {
    const spans: Span[] = []
    for (const obs of observations) {
      try {
        const span = this.convertObservation(obs, sessionId)
        if (span !== null) {
          spans.push(span)
        }
      } catch {
        // Failed to convert observation; skip it.
      }
    }
    return spans
  }

  /**
   * Route a single Langfuse observation to the appropriate span converter.
   *
   * Langfuse normalizes traces from ALL frameworks into its own Observation
   * format. The `obs.type` field is universal across frameworks:
   *
   * - GENERATION — LLM call (LangChain, Strands, LlamaIndex, etc.)
   * - TOOL — Tool invocation (LangChain sends these)
   * - CHAIN — Orchestration/agent (root chain = agent invocation)
   * - SPAN — Strands-specific spans (fallback by `obs.name`)
   *
   * Routing:
   *     obs.type == "GENERATION"                        → InferenceSpan
   *     obs.type == "TOOL"                              → ToolExecutionSpan
   *     obs.type == "CHAIN" and no parent               → AgentInvocationSpan
   *     obs.type == "AGENT" and no parent               → AgentInvocationSpan (Langfuse v4+)
   *     obs.type == "SPAN", name starts "execute_tool"  → ToolExecutionSpan
   *     obs.type == "SPAN", name starts "invoke_agent"  → AgentInvocationSpan
   *     Otherwise                                       → null (skipped)
   */
  private convertObservation(obs: any, sessionId: string): Span | null {
    const obsType = obs.type

    if (obsType === 'GENERATION') {
      return this.convertGeneration(obs, sessionId)
    }

    if (obsType === 'TOOL') {
      return this.convertToolExecution(obs, sessionId)
    }

    if ((obsType === 'CHAIN' || obsType === 'AGENT') && parentObservationId(obs) === null) {
      return this.convertAgentInvocation(obs, sessionId)
    }

    // Strands-specific fallback for SPAN type
    if (obsType === 'SPAN') {
      const obsName = obs.name || ''
      if (obsName.startsWith('execute_tool')) {
        return this.convertToolExecution(obs, sessionId)
      }
      if (obsName.startsWith('invoke_agent')) {
        return this.convertAgentInvocation(obs, sessionId)
      }
    }

    // Skipping observation.
    return null
  }

  /**
   * Map Langfuse observation metadata to a SpanInfo.
   *
   * Langfuse observation fields used:
   *     obs.trace_id: str                — Langfuse trace ID
   *     obs.id: str                      — Langfuse observation ID (becomes span_id)
   *     obs.parent_observation_id: str   — parent observation ID (or None)
   *     obs.start_time: datetime
   *     obs.end_time: datetime
   */
  private createSpanInfo(obs: any, sessionId: string): SpanInfo {
    return new SpanInfo({
      traceId: obs.traceId ?? obs.trace_id ?? null,
      spanId: obs.id,
      sessionId,
      parentSpanId: parentObservationId(obs),
      startTime: toDate(obs.startTime ?? obs.start_time),
      endTime: toDate(obs.endTime ?? obs.end_time),
    })
  }

  // --- Internal: conversion methods ---

  /**
   * Convert a Langfuse GENERATION observation to an InferenceSpan.
   *
   * @returns InferenceSpan with messages list containing UserMessage and AssistantMessage objects.
   */
  private convertGeneration(obs: any, sessionId: string): InferenceSpan {
    const spanInfo = this.createSpanInfo(obs, sessionId)
    const messages = this.extractMessagesFromGeneration(obs)
    return new InferenceSpan({ spanInfo, messages, metadata: obs.metadata || {} })
  }

  /**
   * Extract typed messages from a GENERATION observation's input and output.
   *
   * Reads obs.input (list of message dicts) and obs.output (single message dict),
   * converting each to UserMessage or AssistantMessage via convertMessage.
   * Messages with unrecognized roles or empty content are dropped.
   */
  private extractMessagesFromGeneration(obs: any): (UserMessage | AssistantMessage)[] {
    const messages: (UserMessage | AssistantMessage)[] = []

    // Process input messages
    const obsInput = obs.input
    if (Array.isArray(obsInput)) {
      for (const msg of obsInput) {
        if (isDict(msg)) {
          const converted = this.convertMessage(msg)
          if (converted) {
            messages.push(converted)
          }
        }
      }
    }

    // Process output message
    const obsOutput = obs.output
    if (isDict(obsOutput)) {
      const converted = this.convertMessage(obsOutput)
      if (converted) {
        messages.push(converted)
      }
    }

    return messages
  }

  /**
   * Convert a single Langfuse message dict to a typed message.
   *
   * Mapping:
   *     role == "assistant" → AssistantMessage (text + tool calls)
   *     role == "user"      → UserMessage (text content)
   *     role == "tool"      → UserMessage (tool result content)
   *     other/empty         → null
   */
  private convertMessage(msg: Record<string, any>): UserMessage | AssistantMessage | null {
    const role = msg.role ?? ''
    const contentData = msg.content ?? []

    if (role === 'assistant') {
      const assistantContent = this.parseAssistantContent(contentData)
      // LangChain format: tool_calls as a separate field
      const toolCalls = msg.tool_calls
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          if (isDict(tc) && 'name' in tc) {
            assistantContent.push(
              new ToolCallContent({
                name: tc.name,
                arguments: tc.args ?? tc.input ?? {},
                toolCallId: tc.id ?? null,
              }),
            )
          }
        }
      }
      return assistantContent.length > 0 ? new AssistantMessage({ content: assistantContent }) : null
    } else if (role === 'user') {
      const userContent = this.parseUserContent(contentData)
      return userContent.length > 0 ? new UserMessage({ content: userContent }) : null
    } else {
      // Tool messages come back as user messages with tool results
      if (Array.isArray(contentData)) {
        const toolContent = this.parseToolResultContent(contentData)
        if (toolContent.length > 0) {
          return new UserMessage({ content: toolContent })
        }
      }
      return null
    }
  }

  /** Parse user message content into typed content blocks. */
  private parseUserContent(contentData: any): (TextContent | ToolResultContent)[] {
    const result: (TextContent | ToolResultContent)[] = []
    if (Array.isArray(contentData)) {
      for (const item of contentData) {
        if (isDict(item) && 'text' in item) {
          result.push(new TextContent({ text: item.text }))
        }
      }
    } else if (typeof contentData === 'string') {
      result.push(new TextContent({ text: contentData }))
    }
    return result
  }

  /** Parse assistant message content into typed content blocks. */
  private parseAssistantContent(contentData: any): (TextContent | ToolCallContent)[] {
    const result: (TextContent | ToolCallContent)[] = []
    if (Array.isArray(contentData)) {
      for (const item of contentData) {
        if (isDict(item)) {
          if ('text' in item) {
            result.push(new TextContent({ text: item.text }))
          } else if ('toolUse' in item) {
            const tu = item.toolUse
            result.push(
              new ToolCallContent({
                name: tu.name,
                arguments: tu.input ?? {},
                toolCallId: tu.toolUseId ?? null,
              }),
            )
          }
        }
      }
    } else if (typeof contentData === 'string') {
      result.push(new TextContent({ text: contentData }))
    }
    return result
  }

  /**
   * Parse tool result content blocks from a Langfuse "tool" role message.
   *
   * Only the first text item in "content" is extracted. Items without a
   * "toolResult" key are skipped.
   */
  private parseToolResultContent(contentData: any[]): (TextContent | ToolResultContent)[] {
    const result: (TextContent | ToolResultContent)[] = []
    for (const item of contentData) {
      if (isDict(item) && 'toolResult' in item) {
        const tr = item.toolResult
        let text = ''
        if ('content' in tr && tr.content) {
          const c = tr.content
          text = Array.isArray(c) ? (c[0]?.text ?? '') : pythonStr(c)
        }
        result.push(
          new ToolResultContent({
            content: text,
            error: tr.error ?? null,
            toolCallId: tr.toolUseId ?? null,
          }),
        )
      }
    }
    return result
  }

  /**
   * Convert a tool observation to a ToolExecutionSpan.
   *
   * Handles two formats:
   * - Strands (obs.type == "SPAN", name starts "execute_tool"): input carries
   *   name/arguments/toolUseId; output is a string or {result, status}.
   * - LangChain / universal (obs.type == "TOOL"): obs.name is the tool,
   *   obs.input is arguments, obs.output is the result.
   */
  private convertToolExecution(obs: any, sessionId: string): ToolExecutionSpan {
    const spanInfo = this.createSpanInfo(obs, sessionId)
    const obsInput = obs.input ?? {}

    let toolName: string
    let toolArguments: Record<string, any>
    let toolCallId: string | null

    if (isDict(obsInput) && 'name' in obsInput) {
      // Strands format: input carries name/arguments/toolUseId
      toolName = obsInput.name ?? ''
      toolArguments = obsInput.arguments ?? {}
      toolCallId = obsInput.toolUseId ?? null
    } else if (obs.type === 'TOOL') {
      // LangChain/universal: obs.name is the tool, obs.input is arguments
      toolName = obs.name || ''
      if (isDict(obsInput)) {
        toolArguments = obsInput
      } else if (typeof obsInput === 'string') {
        // Try parsing as JSON; LangChain may send stringified dicts
        try {
          const parsed = JSON.parse(obsInput)
          toolArguments = isDict(parsed) ? parsed : { input: obsInput }
        } catch {
          toolArguments = { input: obsInput }
        }
      } else if (obsInput) {
        toolArguments = { input: pythonStr(obsInput) }
      } else {
        toolArguments = {}
      }
      toolCallId = null
    } else {
      toolName = ''
      toolArguments = {}
      toolCallId = null
    }

    const [resultContent, resultError] = this.parseToolResult(obs.output)
    const toolCall = new ToolCall({ name: toolName, arguments: toolArguments, toolCallId })
    const toolResult = new ToolResult({ content: resultContent, error: resultError, toolCallId })

    return new ToolExecutionSpan({ spanInfo, toolCall, toolResult, metadata: obs.metadata || {} })
  }

  /** Parse tool execution output into [content, error]. */
  private parseToolResult(obsOutput: any): [string, string | null] {
    if (typeof obsOutput === 'string') {
      return [obsOutput, null]
    }

    if (isDict(obsOutput)) {
      // Strands format: {"result": "...", "status": "success"|"error"}
      if ('result' in obsOutput) {
        const content = obsOutput.result
        const status = obsOutput.status ?? ''
        const error = status === 'success' ? null : status ? pythonStr(status) : null
        return [content, error]
      }
      // LangChain ToolMessage format: {"content": "...", "type": "tool", ...}
      if ('content' in obsOutput) {
        const content = obsOutput.content
        if (typeof content === 'string') {
          return [content, null]
        }
        return [pythonStr(content), null]
      }
      return [pythonStr(obsOutput), null]
    }

    const content = obsOutput !== null && obsOutput !== undefined ? pythonStr(obsOutput) : ''
    return [content, null]
  }

  /**
   * Convert an agent observation to an AgentInvocationSpan.
   *
   * Handles two formats:
   * - Strands (obs.type == "SPAN", name starts "invoke_agent")
   * - LangChain / universal (obs.type == "CHAIN", root observation)
   */
  private convertAgentInvocation(obs: any, sessionId: string): AgentInvocationSpan {
    const spanInfo = this.createSpanInfo(obs, sessionId)
    const obsInput = obs.input
    const obsOutput = obs.output

    // Extract user prompt from input
    const userPrompt = this.extractUserPrompt(obsInput)

    // Extract agent response from output
    const agentResponse = this.extractAgentResponse(obsOutput)

    // Extract available tools from metadata
    const availableTools = this.extractAvailableTools(obs.metadata)

    return new AgentInvocationSpan({
      spanInfo,
      userPrompt,
      agentResponse,
      availableTools,
      metadata: obs.metadata || {},
    })
  }

  /** Extract plain text from a message content field. */
  private extractTextFromContent(content: any): string {
    if (typeof content === 'string') {
      let parsed: any
      try {
        parsed = JSON.parse(content)
      } catch {
        return content
      }
      return this.firstTextFromList(parsed) ?? content
    }
    if (Array.isArray(content)) {
      return this.firstTextFromList(content) ?? ''
    }
    return content ? pythonStr(content) : ''
  }

  /** Return the first "text" value from a list of dicts, or null. */
  private firstTextFromList(items: any): string | null {
    if (Array.isArray(items)) {
      for (const item of items) {
        if (isDict(item) && 'text' in item) {
          return item.text
        }
      }
    }
    return null
  }

  /**
   * Find content of the first message matching any of the given roles.
   *
   * Searches `messages` (a list of dicts with `type` and `content` keys)
   * for the first entry whose `type` is in *roles*. Returns null when no
   * match is found so callers can fall through to other extraction strategies.
   */
  private findMessageContentByRole(messages: any, roles: string[], reverse = false): string | null {
    if (!Array.isArray(messages)) {
      return null
    }
    const items = reverse ? [...messages].reverse() : messages
    for (const msg of items) {
      if (isDict(msg) && roles.includes(msg.type)) {
        return pythonStr(msg.content ?? '')
      }
    }
    // Fallback: last message
    if (messages.length > 0 && isDict(messages[messages.length - 1])) {
      return pythonStr(messages[messages.length - 1].content ?? '')
    }
    return null
  }

  /** Extract user prompt string from observation input. */
  private extractUserPrompt(obsInput: any): string {
    if (typeof obsInput === 'string') {
      return obsInput
    }
    if (Array.isArray(obsInput)) {
      for (const item of obsInput) {
        if (!isDict(item)) {
          continue
        }
        if ('text' in item) {
          return item.text
        }
        // Strands message-list format via OTEL→Langfuse
        if (['user', 'human'].includes(item.role)) {
          return this.extractTextFromContent(item.content)
        }
      }
    }
    if (isDict(obsInput)) {
      if ('text' in obsInput) {
        return obsInput.text
      }
      if ('input' in obsInput) {
        return pythonStr(obsInput.input)
      }
      if ('messages' in obsInput) {
        const result = this.findMessageContentByRole(obsInput.messages, ['human', 'user'])
        if (result !== null) {
          return result
        }
      }
    }
    return obsInput ? pythonStr(obsInput) : ''
  }

  /** Extract agent response string from observation output. */
  private extractAgentResponse(obsOutput: any): string {
    if (typeof obsOutput === 'string') {
      return obsOutput
    }
    if (Array.isArray(obsOutput)) {
      // Strands message-list format via OTEL→Langfuse
      for (const item of [...obsOutput].reverse()) {
        if (isDict(item) && ['assistant', 'ai'].includes(item.role)) {
          return this.extractTextFromContent(item.content)
        }
      }
    }
    if (isDict(obsOutput)) {
      if ('text' in obsOutput) {
        return obsOutput.text
      }
      if ('message' in obsOutput) {
        return obsOutput.message
      }
      if ('output' in obsOutput) {
        return pythonStr(obsOutput.output)
      }
      if ('content' in obsOutput) {
        const content = obsOutput.content
        if (Array.isArray(content)) {
          for (const item of content) {
            if (isDict(item) && 'text' in item) {
              return item.text
            }
          }
        } else if (typeof content === 'string') {
          return content
        }
      }
      if ('messages' in obsOutput) {
        const result = this.findMessageContentByRole(obsOutput.messages, ['ai', 'assistant'], true)
        if (result !== null) {
          return result
        }
      }
    }
    return obsOutput ? pythonStr(obsOutput) : ''
  }

  /** Extract available tool configurations from observation metadata. */
  private extractAvailableTools(metadata: any): ToolConfig[] {
    if (!metadata || !isDict(metadata)) {
      return []
    }
    const toolsData = metadata.tools
    if (!toolsData) {
      return []
    }
    try {
      const toolsList = typeof toolsData === 'string' ? JSON.parse(toolsData) : toolsData
      if (!Array.isArray(toolsList)) {
        return []
      }
      return toolsList.filter((name) => typeof name === 'string').map((name) => new ToolConfig({ name }))
    } catch {
      return []
    }
  }

  /**
   * Extract the final agent response from the session for TaskOutput.output.
   *
   * Returns the last AgentInvocationSpan.agent_response. May be empty when
   * the agent ended on a tool_use rather than producing a text response.
   */
  private extractOutput(session: Session): string {
    for (const trace of [...session.traces].reverse()) {
      for (const span of [...trace.spans].reverse()) {
        if (span instanceof AgentInvocationSpan) {
          return span.agentResponse
        }
      }
    }
    return ''
  }
}

/** HTTP-backed Langfuse client using the public REST API. */
class LangfuseHttpClient implements LangfuseClient {
  constructor(
    private readonly publicKey: string,
    private readonly secretKey: string,
    private readonly host: string,
    private readonly timeoutMs: number,
  ) {}

  listTraces(sessionId: string, page: number, limit: number): Promise<LangfusePage> {
    return this.get('/api/public/traces', { sessionId, page, limit })
  }

  listObservations(traceId: string, page: number, limit: number): Promise<LangfusePage> {
    return this.get('/api/public/observations', { traceId, page, limit })
  }

  private async get(path: string, query: Record<string, string | number>): Promise<LangfusePage> {
    const url = new URL(path, this.host)
    Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, String(value)))
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`${this.publicKey}:${this.secretKey}`).toString('base64')}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) {
      throw new ProviderError(`Langfuse HTTP ${response.status}`)
    }
    const body = (await response.json()) as any
    return { data: body.data ?? [], totalPages: body.meta?.totalPages ?? body.meta?.total_pages ?? 1 }
  }
}

function parentObservationId(obs: any): string | null {
  return obs.parentObservationId ?? obs.parent_observation_id ?? null
}

function isDict(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toDate(value: unknown): Date {
  if (value instanceof Date) {
    return value
  }
  if (typeof value === 'number') {
    return new Date(value)
  }
  if (typeof value === 'string') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? new Date(0) : date
  }
  return new Date(0)
}

/** Coerce a value to a string the way Python's `str()` would. */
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
