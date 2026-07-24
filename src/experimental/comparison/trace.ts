import { randomUUID } from 'node:crypto'
import {
  AfterToolCallEvent,
  BeforeToolCallEvent,
  type AgentTrace,
  type JSONValue,
  type ToolResultBlock,
} from '@strands-agents/sdk'
import {
  AgentInvocationSpan,
  Session,
  SpanInfo,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  Trace,
  type Span,
} from '../../types/trace.js'

export interface ComparisonAgentTrace {
  readonly id: string
  readonly name: string
  readonly parentId: string | null
  readonly startTime: number
  readonly endTime: number | null
  readonly duration: number
  readonly children: readonly ComparisonAgentTrace[]
  readonly metadata: Readonly<Record<string, string>>
  readonly message: unknown
}

export interface CapturedToolCall {
  toolName: string
  toolUseId: string | null
  input: unknown
  output: string | null
  error: string | null
  success: boolean | null
  startTime: number
  endTime: number | null
  durationMs: number | null
  turn: number
  source: 'hook' | 'trace'
}

export interface ComparisonTurnTrace {
  turn: number
  prompt: string
  response: string
  startTime: number
  endTime: number
  traces: readonly ComparisonAgentTrace[]
}

export interface ToolTimingSummary {
  tracedCallCount: number
  wallClockMs: number
  overlapMs: number
  maxConcurrency: number
}

export interface ToolTraceCapture {
  setTurn(turn: number): void
  readonly calls: CapturedToolCall[]
  dispose(): void
}

interface HookableAgent {
  addHook(eventType: typeof BeforeToolCallEvent | typeof AfterToolCallEvent, callback: (event: any) => void): () => void
}

interface ToolDescriptionAgent {
  toolRegistry?: {
    list?: () => {
      toolSpec?: {
        name?: string
        description?: string
        inputSchema?: Record<string, unknown>
      }
    }[]
  }
}

/**
 * Capture tool calls with SDK hooks when the target is a local Agent.
 *
 * Hooks are preferable to the SDK's lightweight trace pointer for concurrent
 * calls because each hook carries its own tool-use ID.
 */
export function captureToolCalls(agent: unknown): ToolTraceCapture {
  const calls: CapturedToolCall[] = []
  const pending = new Map<string, { startTime: number; turn: number; input: unknown; toolName: string }[]>()
  const cleanup: (() => void)[] = []
  let currentTurn = 0

  if (hasHooks(agent)) {
    cleanup.push(
      agent.addHook(BeforeToolCallEvent, (event) => {
        const key = event.toolUse.toolUseId
        const stack = pending.get(key) ?? []
        stack.push({
          startTime: Date.now(),
          turn: currentTurn,
          input: event.toolUse.input,
          toolName: event.toolUse.name,
        })
        pending.set(key, stack)
      }),
      agent.addHook(AfterToolCallEvent, (event) => {
        const key = event.toolUse.toolUseId
        const stack = pending.get(key)
        const started = stack?.pop()
        if (stack?.length === 0) pending.delete(key)
        const endTime = Date.now()
        const result = event.result
        calls.push({
          toolName: event.toolUse.name,
          toolUseId: key,
          input: started?.input ?? event.toolUse.input,
          output: toolResultText(result),
          error: event.error?.message ?? result.error?.message ?? null,
          success: result.status === 'success',
          startTime: started?.startTime ?? endTime,
          endTime,
          durationMs: started === undefined ? null : endTime - started.startTime,
          turn: started?.turn ?? currentTurn,
          source: 'hook',
        })
      }),
    )
  }

  return {
    setTurn(turn) {
      currentTurn = turn
    },
    calls,
    dispose() {
      for (const remove of cleanup) remove()
    },
  }
}

/** Fill in calls from local SDK traces when hook capture was unavailable. */
export function deriveToolCallsFromTraces(turns: readonly ComparisonTurnTrace[]): CapturedToolCall[] {
  const calls: CapturedToolCall[] = []
  for (const turn of turns) {
    const inputs = toolInputsFromModelTraces(turn.traces)
    for (const trace of flattenAgentTraces(turn.traces)) {
      const toolName = trace.metadata.toolName ?? trace.name.match(/^Tool: (.+)$/)?.[1]
      if (!toolName) continue
      const toolUseId = trace.metadata.toolUseId ?? null
      const input = toolUseId === null ? undefined : inputs.get(toolUseId)
      calls.push({
        toolName,
        toolUseId,
        input,
        output: null,
        error: null,
        success: null,
        startTime: trace.startTime,
        endTime: trace.endTime,
        durationMs: trace.endTime === null ? null : trace.endTime - trace.startTime,
        turn: turn.turn,
        source: 'trace',
      })
    }
  }
  return calls
}

export function summarizeToolTiming(calls: readonly CapturedToolCall[]): ToolTimingSummary {
  const intervals = calls.flatMap((call) =>
    call.endTime === null || call.endTime < call.startTime
      ? []
      : [{ start: call.startTime, end: call.endTime, duration: call.endTime - call.startTime }],
  )
  if (intervals.length === 0) {
    return { tracedCallCount: 0, wallClockMs: 0, overlapMs: 0, maxConcurrency: 0 }
  }

  const events = intervals.flatMap((interval) => [
    { time: interval.start, delta: 1 },
    { time: interval.end, delta: -1 },
  ])
  events.sort((left, right) => left.time - right.time || left.delta - right.delta)

  let active = 0
  let maxConcurrency = 0
  let wallClockMs = 0
  let previousTime = events[0]!.time
  for (const event of events) {
    if (active > 0) wallClockMs += event.time - previousTime
    active += event.delta
    maxConcurrency = Math.max(maxConcurrency, active)
    previousTime = event.time
  }
  const summedDuration = intervals.reduce((sum, interval) => sum + interval.duration, 0)
  return {
    tracedCallCount: intervals.length,
    wallClockMs,
    overlapMs: Math.max(0, summedDuration - wallClockMs),
    maxConcurrency,
  }
}

export function buildComparisonSession(
  sessionId: string,
  turns: readonly ComparisonTurnTrace[],
  toolCalls: readonly CapturedToolCall[],
  agent: unknown,
): Session {
  const availableTools = extractAvailableTools(agent)
  const traces = turns.map((turn) => {
    const traceId = randomUUID().replaceAll('-', '')
    const invocationSpanId = randomUUID().replaceAll('-', '').slice(0, 16)
    const spans: Span[] = [
      new AgentInvocationSpan({
        spanInfo: new SpanInfo({
          traceId,
          spanId: invocationSpanId,
          sessionId,
          startTime: new Date(turn.startTime),
          endTime: new Date(turn.endTime),
        }),
        userPrompt: turn.prompt,
        agentResponse: turn.response,
        availableTools,
        metadata: { turn: turn.turn },
      }),
    ]

    for (const call of toolCalls.filter((item) => item.turn === turn.turn)) {
      const endTime = call.endTime ?? call.startTime
      spans.push(
        new ToolExecutionSpan({
          spanInfo: new SpanInfo({
            traceId,
            spanId: call.toolUseId ?? randomUUID().replaceAll('-', '').slice(0, 16),
            parentSpanId: invocationSpanId,
            sessionId,
            startTime: new Date(call.startTime),
            endTime: new Date(endTime),
          }),
          toolCall: new ToolCall({
            name: call.toolName,
            arguments: asArguments(call.input),
            toolCallId: call.toolUseId,
          }),
          toolResult: new ToolResult({
            content: call.output ?? '',
            error: call.error,
            toolCallId: call.toolUseId,
          }),
          metadata: {
            timing_source: call.source,
            timing_complete: call.endTime !== null,
            ...(call.success !== null && { success: call.success }),
          },
        }),
      )
    }
    return new Trace({ traceId, sessionId, spans })
  })
  return new Session({ sessionId, traces })
}

export function flattenAgentTraces(traces: readonly ComparisonAgentTrace[]): ComparisonAgentTrace[] {
  const flattened: ComparisonAgentTrace[] = []
  const visit = (trace: ComparisonAgentTrace): void => {
    flattened.push(trace)
    for (const child of trace.children) visit(child)
  }
  for (const trace of traces) visit(trace)
  return flattened
}

function hasHooks(value: unknown): value is HookableAgent {
  return typeof value === 'object' && value !== null && typeof (value as { addHook?: unknown }).addHook === 'function'
}

function toolResultText(result: ToolResultBlock): string {
  const parts = result.content.map((item) => {
    if (item.type === 'textBlock') return item.text
    if (item.type === 'jsonBlock') return JSON.stringify(item.json)
    return JSON.stringify(item)
  })
  return parts.join('\n')
}

function toolInputsFromModelTraces(traces: readonly ComparisonAgentTrace[]): Map<string, JSONValue> {
  const inputs = new Map<string, JSONValue>()
  for (const trace of flattenAgentTraces(traces)) {
    const message = trace.message as { content?: { type?: string; toolUseId?: string; input?: JSONValue }[] } | null
    for (const block of message?.content ?? []) {
      if (block.type === 'toolUseBlock' && block.toolUseId) inputs.set(block.toolUseId, block.input ?? null)
    }
  }
  return inputs
}

function extractAvailableTools(agent: unknown): ToolConfig[] {
  const tools = (agent as ToolDescriptionAgent | null)?.toolRegistry?.list?.() ?? []
  return tools.flatMap((tool) => {
    const spec = tool.toolSpec
    if (!spec?.name) return []
    return [
      new ToolConfig({
        name: spec.name,
        description: spec.description ?? null,
        parameters: spec.inputSchema ?? null,
      }),
    ]
  })
}

function asArguments(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value }
}

// Ensure the public structural type stays compatible with the SDK class.
const _agentTraceCompatibility: ComparisonAgentTrace | null = null as AgentTrace | null
void _agentTraceCompatibility
