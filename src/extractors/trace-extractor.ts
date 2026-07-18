import {
  EvaluationLevel,
  Role,
  type AgentInvocationSpan,
  type AssistantMessage,
  type Context,
  type HistoryEntry,
  type Session,
  type SessionLevelInput,
  type ToolConfig,
  type ToolExecution,
  type ToolExecutionSpan,
  type ToolLevelInput,
  type Trace,
  type TraceLevelInput,
  type UserMessage,
  isAgentInvocationSpan,
  isSession,
  isToolExecutionSpan,
  textContent,
} from '../types/trace.js'

/** Extracts structured evaluation inputs from Session traces. */
export class TraceExtractor {
  readonly evaluationLevel: EvaluationLevel

  constructor(evaluationLevel: EvaluationLevel) {
    this.evaluationLevel = evaluationLevel
  }

  /** Extract evaluation inputs based on configured level. */
  extract(session: Session): TraceLevelInput[] | ToolLevelInput[] | SessionLevelInput {
    if (!isSession(session)) {
      const typeName = (session as { constructor?: { name?: string } })?.constructor?.name ?? typeof session
      throw new TypeError(`Expected Session object, got ${typeName}`)
    }
    switch (this.evaluationLevel) {
      case EvaluationLevel.Trace:
        return this.extractTraceLevel(session)
      case EvaluationLevel.ToolCall:
        return this.extractToolLevel(session)
      case EvaluationLevel.Session:
        return this.extractSessionLevel(session)
    }
    throw new Error(`Unsupported evaluation level: ${String(this.evaluationLevel)}`)
  }

  /** Extract trace-level inputs with session history up to each turn. */
  private extractTraceLevel(session: Session): TraceLevelInput[] {
    const inputs: TraceLevelInput[] = []
    const previousTurns: HistoryEntry[] = []
    for (const trace of session.traces) {
      const toolSpans = this.findToolExecutionSpans(trace)
      for (const span of trace.spans) {
        if (!isAgentInvocationSpan(span)) continue
        const user: UserMessage = { role: Role.User, content: [textContent(span.userPrompt)] }
        previousTurns.push(user)
        if (toolSpans.length > 0) {
          previousTurns.push(toolSpans.map((toolSpan) => this.toToolExecution(toolSpan)))
        }
        inputs.push({
          spanInfo: span.spanInfo,
          agentResponse: textContent(span.agentResponse),
          sessionHistory: [...previousTurns],
        })
        const assistant: AssistantMessage = { role: Role.Assistant, content: [textContent(span.agentResponse)] }
        previousTurns.push(assistant)
      }
    }
    return inputs
  }

  /** Extract tool-level inputs with session and tool context. */
  private extractToolLevel(session: Session): ToolLevelInput[] {
    const inputs: ToolLevelInput[] = []
    const sessionHistory: HistoryEntry[] = []
    let availableTools: ToolConfig[] = []
    for (const trace of session.traces) {
      const agentSpan = this.findAgentInvocationSpan(trace)
      const toolSpans = this.findToolExecutionSpans(trace)
      if (agentSpan?.availableTools.length) availableTools = agentSpan.availableTools
      if (agentSpan?.userPrompt) {
        sessionHistory.push({ role: Role.User, content: [textContent(agentSpan.userPrompt)] })
      }
      for (const toolSpan of toolSpans) {
        inputs.push({
          spanInfo: toolSpan.spanInfo,
          availableTools,
          toolExecutionDetails: toolSpan,
          sessionHistory: [...sessionHistory],
        })
      }
      if (toolSpans.length > 0) sessionHistory.push(toolSpans.map((span) => this.toToolExecution(span)))
      if (agentSpan?.agentResponse) {
        sessionHistory.push({ role: Role.Assistant, content: [textContent(agentSpan.agentResponse)] })
      }
    }
    return inputs
  }

  /** Extract session-level input with full history. */
  private extractSessionLevel(session: Session): SessionLevelInput {
    const sessionHistory: Context[] = []
    let availableTools: ToolConfig[] = []
    let firstAgentSpan: AgentInvocationSpan | undefined
    for (const trace of session.traces) {
      const toolExecutions = this.findToolExecutionSpans(trace).map((span) => this.toToolExecution(span))
      for (const span of trace.spans) {
        if (!isAgentInvocationSpan(span)) continue
        firstAgentSpan ??= span
        if (availableTools.length === 0 && span.availableTools.length > 0) availableTools = span.availableTools
        sessionHistory.push({
          userPrompt: textContent(span.userPrompt),
          agentResponse: textContent(span.agentResponse),
          toolExecutionHistory: toolExecutions.length > 0 ? toolExecutions : null,
        })
      }
    }
    if (!firstAgentSpan) throw new Error('No AgentInvocationSpan found in session')
    return {
      spanInfo: firstAgentSpan.spanInfo,
      sessionHistory,
      availableTools: availableTools.length > 0 ? availableTools : null,
    }
  }

  /** Find the AgentInvocationSpan in a trace. */
  private findAgentInvocationSpan(trace: Trace): AgentInvocationSpan | undefined {
    return trace.spans.find(isAgentInvocationSpan)
  }

  /** Find all ToolExecutionSpans in a trace. */
  private findToolExecutionSpans(trace: Trace): ToolExecutionSpan[] {
    return trace.spans.filter(isToolExecutionSpan)
  }

  private toToolExecution(span: ToolExecutionSpan): ToolExecution {
    return { toolCall: span.toolCall, toolResult: span.toolResult }
  }
}
