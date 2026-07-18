/**
 * Generic trace types for agent observability.
 *
 * These types represent standard observability primitives for agents.
 */

export enum Role {
  User = 'user',
  Assistant = 'assistant',
}

export enum ContentType {
  Text = 'text',
  ToolUse = 'tool_use',
  ToolResult = 'tool_result',
}

export enum SpanType {
  Inference = 'inference',
  ToolExecution = 'execute_tool',
  AgentInvocation = 'invoke_agent',
}

/** Type of evaluation based on trace granularity. */
export enum EvaluationLevel {
  Session = 'Session',
  Trace = 'Trace',
  ToolCall = 'ToolCall',
}

export class ToolCall {
  name: string
  arguments: Record<string, unknown>
  toolCallId: string | null

  constructor(options: { name: string; arguments: Record<string, unknown>; toolCallId?: string | null }) {
    this.name = options.name
    this.arguments = options.arguments
    this.toolCallId = options.toolCallId ?? null
  }
}

export class ToolResult {
  content: string
  error: string | null
  toolCallId: string | null

  constructor(options: { content: string; error?: string | null; toolCallId?: string | null }) {
    this.content = options.content
    this.error = options.error ?? null
    this.toolCallId = options.toolCallId ?? null
  }
}

export class ToolConfig {
  name: string
  description: string | null
  parameters: Record<string, unknown> | null

  constructor(options: { name: string; description?: string | null; parameters?: Record<string, unknown> | null }) {
    this.name = options.name
    this.description = options.description ?? null
    this.parameters = options.parameters ?? null
  }
}

export class TextContent {
  contentType: ContentType.Text
  text: string

  constructor(options: { text: string; contentType?: ContentType.Text }) {
    this.contentType = options.contentType ?? ContentType.Text
    this.text = options.text
  }
}

export class ToolCallContent extends ToolCall {
  contentType: ContentType.ToolUse

  constructor(options: {
    name: string
    arguments: Record<string, unknown>
    toolCallId?: string | null
    contentType?: ContentType.ToolUse
  }) {
    super(options)
    this.contentType = options.contentType ?? ContentType.ToolUse
  }
}

export class ToolResultContent extends ToolResult {
  contentType: ContentType.ToolResult

  constructor(options: {
    content: string
    error?: string | null
    toolCallId?: string | null
    contentType?: ContentType.ToolResult
  }) {
    super(options)
    this.contentType = options.contentType ?? ContentType.ToolResult
  }
}

export class UserMessage {
  role: Role.User
  content: (TextContent | ToolResultContent)[]

  constructor(options: { content: (TextContent | ToolResultContent)[]; role?: Role.User }) {
    this.role = options.role ?? Role.User
    this.content = options.content
  }
}

export class AssistantMessage {
  role: Role.Assistant
  content: (TextContent | ToolCallContent)[]

  constructor(options: { content: (TextContent | ToolCallContent)[]; role?: Role.Assistant }) {
    this.role = options.role ?? Role.Assistant
    this.content = options.content
  }
}

export class SpanInfo {
  traceId: string | null
  spanId: string | null
  sessionId: string
  parentSpanId: string | null
  startTime: Date
  endTime: Date

  constructor(options: {
    sessionId: string
    startTime: Date
    endTime: Date
    traceId?: string | null
    spanId?: string | null
    parentSpanId?: string | null
  }) {
    this.traceId = options.traceId ?? null
    this.spanId = options.spanId ?? null
    this.sessionId = options.sessionId
    this.parentSpanId = options.parentSpanId ?? null
    this.startTime = options.startTime
    this.endTime = options.endTime
  }

  /** Serialize datetime fields in UTC timezone with ISO format. */
  static serializeDatetimeUtc(date: Date): string {
    // Return ISO format string with 'Z' suffix for UTC, matching Python's
    // strftime("%Y-%m-%dT%H:%M:%S.%fZ") microsecond (6-digit) precision.
    // JS Date only has millisecond resolution, so the trailing digits are zeros.
    return date.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z')
  }
}

export class BaseSpan {
  spanInfo: SpanInfo
  metadata: Record<string, unknown> | null

  constructor(options: { spanInfo: SpanInfo; metadata?: Record<string, unknown> | null }) {
    this.spanInfo = options.spanInfo
    this.metadata = options.metadata ?? {}
  }
}

export class InferenceSpan extends BaseSpan {
  spanType: SpanType.Inference
  messages: (UserMessage | AssistantMessage)[]

  constructor(options: {
    spanInfo: SpanInfo
    messages: (UserMessage | AssistantMessage)[]
    metadata?: Record<string, unknown> | null
    spanType?: SpanType.Inference
  }) {
    super(options)
    this.spanType = options.spanType ?? SpanType.Inference
    this.messages = options.messages
  }
}

export class ToolExecutionSpan extends BaseSpan {
  spanType: SpanType.ToolExecution
  toolCall: ToolCall
  toolResult: ToolResult

  constructor(options: {
    spanInfo: SpanInfo
    toolCall: ToolCall
    toolResult: ToolResult
    metadata?: Record<string, unknown> | null
    spanType?: SpanType.ToolExecution
  }) {
    super(options)
    this.spanType = options.spanType ?? SpanType.ToolExecution
    this.toolCall = options.toolCall
    this.toolResult = options.toolResult
  }
}

export class AgentInvocationSpan extends BaseSpan {
  spanType: SpanType.AgentInvocation
  userPrompt: string
  agentResponse: string
  availableTools: ToolConfig[]
  systemPrompt: string | null

  constructor(options: {
    spanInfo: SpanInfo
    userPrompt: string
    agentResponse: string
    availableTools: ToolConfig[]
    systemPrompt?: string | null
    metadata?: Record<string, unknown> | null
    spanType?: SpanType.AgentInvocation
  }) {
    super(options)
    this.spanType = options.spanType ?? SpanType.AgentInvocation
    this.userPrompt = options.userPrompt
    this.agentResponse = options.agentResponse
    this.availableTools = options.availableTools
    this.systemPrompt = options.systemPrompt ?? null
  }
}

export type Span = InferenceSpan | ToolExecutionSpan | AgentInvocationSpan

export class Trace {
  spans: Span[]
  traceId: string
  sessionId: string

  constructor(options: { spans: Span[]; traceId: string; sessionId: string }) {
    this.spans = options.spans
    this.traceId = options.traceId
    this.sessionId = options.sessionId
  }
}

export class Session {
  traces: Trace[]
  sessionId: string

  constructor(options: { traces: Trace[]; sessionId: string }) {
    this.traces = options.traces
    this.sessionId = options.sessionId
  }
}

/** Base class for all evaluation inputs. */
export interface BaseEvaluationInput {
  spanInfo: SpanInfo
}

export class ToolExecution {
  toolCall: ToolCall
  toolResult: ToolResult

  constructor(options: { toolCall: ToolCall; toolResult: ToolResult }) {
    this.toolCall = options.toolCall
    this.toolResult = options.toolResult
  }
}

export class Context {
  userPrompt: TextContent
  agentResponse: TextContent
  toolExecutionHistory: ToolExecution[] | null

  constructor(options: {
    userPrompt: TextContent
    agentResponse: TextContent
    toolExecutionHistory?: ToolExecution[] | null
  }) {
    this.userPrompt = options.userPrompt
    this.agentResponse = options.agentResponse
    this.toolExecutionHistory = options.toolExecutionHistory ?? null
  }
}

/** Input for session-level evaluators. */
export interface SessionLevelInput extends BaseEvaluationInput {
  sessionHistory: Context[]
  availableTools?: ToolConfig[] | null
}

export type HistoryEntry = UserMessage | ToolExecution[] | AssistantMessage

/** Input for trace-level evaluators. */
export interface TraceLevelInput extends BaseEvaluationInput {
  agentResponse: TextContent
  sessionHistory: HistoryEntry[]
}

/** Input for tool-level evaluators. */
export interface ToolLevelInput extends BaseEvaluationInput {
  availableTools: ToolConfig[]
  toolExecutionDetails: ToolExecutionSpan
  sessionHistory: HistoryEntry[]
}

export interface EvaluatorScore {
  explanation: string
  value?: number | null
  error?: string | null
}

export interface TokenUsage {
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface EvaluatorResult {
  spanInfo: SpanInfo
  evaluatorName: string
  score: EvaluatorScore
  tokenUsage?: TokenUsage | null
}

export interface EvaluationResponse {
  evaluatorResults: EvaluatorResult[]
}

type AnyRecord = Record<string, any>

function read<T>(value: AnyRecord, camel: string, snake: string, fallback?: T): T {
  return (value[camel] ?? value[snake] ?? fallback) as T
}

export function textContent(text: string): TextContent {
  return new TextContent({ text })
}

export function spanInfoFromJSON(value: AnyRecord): SpanInfo {
  return new SpanInfo({
    traceId: read(value, 'traceId', 'trace_id', null),
    spanId: read(value, 'spanId', 'span_id', null),
    sessionId: read(value, 'sessionId', 'session_id'),
    parentSpanId: read(value, 'parentSpanId', 'parent_span_id', null),
    startTime: new Date(read(value, 'startTime', 'start_time')),
    endTime: new Date(read(value, 'endTime', 'end_time')),
  })
}

function toolCallFromJSON(value: AnyRecord): ToolCall {
  return new ToolCall({
    name: value.name as string,
    arguments: (value.arguments ?? {}) as Record<string, unknown>,
    toolCallId: read(value, 'toolCallId', 'tool_call_id', null),
  })
}

function toolResultFromJSON(value: AnyRecord): ToolResult {
  return new ToolResult({
    content: String(value.content ?? ''),
    error: (value.error ?? null) as string | null,
    toolCallId: read(value, 'toolCallId', 'tool_call_id', null),
  })
}

function messageFromJSON(value: AnyRecord): UserMessage | AssistantMessage {
  const role = value.role === Role.User ? Role.User : Role.Assistant
  const blocks = ((value.content ?? []) as AnyRecord[]).map((block) => {
    const kind = read<string>(block, 'contentType', 'content_type', ContentType.Text)
    if (kind === ContentType.ToolUse) {
      return new ToolCallContent({
        name: block.name as string,
        arguments: (block.arguments ?? {}) as Record<string, unknown>,
        toolCallId: read(block, 'toolCallId', 'tool_call_id', null),
      })
    }
    if (kind === ContentType.ToolResult) {
      return new ToolResultContent({
        content: String(block.content ?? ''),
        error: (block.error ?? null) as string | null,
        toolCallId: read(block, 'toolCallId', 'tool_call_id', null),
      })
    }
    return textContent(String(block.text ?? ''))
  })
  return role === Role.User
    ? new UserMessage({ content: blocks as (TextContent | ToolResultContent)[] })
    : new AssistantMessage({ content: blocks as (TextContent | ToolCallContent)[] })
}

export function spanFromJSON(value: AnyRecord): Span {
  const spanType = read<SpanType>(value, 'spanType', 'span_type')
  const spanInfo = spanInfoFromJSON(read(value, 'spanInfo', 'span_info'))
  const metadata = (value.metadata ?? {}) as Record<string, unknown>
  if (spanType === SpanType.ToolExecution) {
    return new ToolExecutionSpan({
      spanInfo,
      metadata,
      toolCall: toolCallFromJSON(read(value, 'toolCall', 'tool_call')),
      toolResult: toolResultFromJSON(read(value, 'toolResult', 'tool_result')),
    })
  }
  if (spanType === SpanType.AgentInvocation) {
    return new AgentInvocationSpan({
      spanInfo,
      metadata,
      userPrompt: read(value, 'userPrompt', 'user_prompt', ''),
      agentResponse: read(value, 'agentResponse', 'agent_response', ''),
      availableTools: read<AnyRecord[]>(value, 'availableTools', 'available_tools', []).map(
        (tool) =>
          new ToolConfig({
            name: tool.name as string,
            description: (tool.description ?? null) as string | null,
            parameters: (tool.parameters ?? null) as Record<string, unknown> | null,
          }),
      ),
      systemPrompt: read(value, 'systemPrompt', 'system_prompt', null),
    })
  }
  if (spanType !== SpanType.Inference) throw new TypeError(`Unsupported span type: ${String(spanType)}`)
  return new InferenceSpan({
    spanInfo,
    metadata,
    messages: ((value.messages ?? []) as AnyRecord[]).map(messageFromJSON),
  })
}

export function sessionFromJSON(value: AnyRecord): Session {
  return new Session({
    sessionId: read(value, 'sessionId', 'session_id'),
    traces: ((value.traces ?? []) as AnyRecord[]).map(
      (trace) =>
        new Trace({
          traceId: read(trace, 'traceId', 'trace_id'),
          sessionId: read(trace, 'sessionId', 'session_id'),
          spans: ((trace.spans ?? []) as AnyRecord[]).map(spanFromJSON),
        }),
    ),
  })
}

export function spanInfoToJSON(value: SpanInfo): Record<string, unknown> {
  return {
    trace_id: value.traceId ?? null,
    span_id: value.spanId ?? null,
    session_id: value.sessionId,
    parent_span_id: value.parentSpanId ?? null,
    start_time: SpanInfo.serializeDatetimeUtc(value.startTime),
    end_time: SpanInfo.serializeDatetimeUtc(value.endTime),
  }
}

function toolCallToJSON(value: ToolCall): Record<string, unknown> {
  return {
    name: value.name,
    arguments: value.arguments,
    tool_call_id: value.toolCallId ?? null,
  }
}

function toolResultToJSON(value: ToolResult): Record<string, unknown> {
  return {
    content: value.content,
    error: value.error ?? null,
    tool_call_id: value.toolCallId ?? null,
  }
}

function messageToJSON(value: UserMessage | AssistantMessage): Record<string, unknown> {
  return {
    role: value.role,
    content: value.content.map((block) => {
      if (block.contentType === ContentType.ToolUse) {
        return { content_type: block.contentType, ...toolCallToJSON(block) }
      }
      if (block.contentType === ContentType.ToolResult) {
        return { content_type: block.contentType, ...toolResultToJSON(block) }
      }
      return { content_type: block.contentType, text: block.text }
    }),
  }
}

export function spanToJSON(value: Span): Record<string, unknown> {
  const base = {
    span_type: value.spanType,
    span_info: spanInfoToJSON(value.spanInfo),
    metadata: value.metadata ?? {},
  }
  if (value.spanType === SpanType.ToolExecution) {
    return {
      ...base,
      tool_call: toolCallToJSON(value.toolCall),
      tool_result: toolResultToJSON(value.toolResult),
    }
  }
  if (value.spanType === SpanType.AgentInvocation) {
    return {
      ...base,
      user_prompt: value.userPrompt,
      agent_response: value.agentResponse,
      available_tools: value.availableTools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? null,
        parameters: tool.parameters ?? null,
      })),
      system_prompt: value.systemPrompt ?? null,
    }
  }
  return { ...base, messages: value.messages.map(messageToJSON) }
}

export function sessionToJSON(value: Session): Record<string, unknown> {
  return {
    session_id: value.sessionId,
    traces: value.traces.map((trace) => ({
      trace_id: trace.traceId,
      session_id: trace.sessionId,
      spans: trace.spans.map(spanToJSON),
    })),
  }
}

export function isSession(value: unknown): value is Session {
  return typeof value === 'object' && value !== null && Array.isArray((value as Session).traces)
}

export function isToolExecutionSpan(span: Span): span is ToolExecutionSpan {
  return span.spanType === SpanType.ToolExecution
}

export function isAgentInvocationSpan(span: Span): span is AgentInvocationSpan {
  return span.spanType === SpanType.AgentInvocation
}
