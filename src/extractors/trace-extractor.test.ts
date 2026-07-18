import { describe, expect, test } from 'vitest'
import { TraceExtractor } from './index.js'
import {
  AgentInvocationSpan,
  EvaluationLevel,
  Role,
  Session,
  type SessionLevelInput,
  SpanInfo,
  type TextContent,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  type ToolLevelInput,
  ToolResult,
  Trace,
  type TraceLevelInput,
  type UserMessage,
} from '../types/trace.js'

function sessionWithConversation(): Session {
  const now = new Date()
  const span1 = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test', spanId: '1', startTime: now, endTime: now }),
    userPrompt: 'What is 2+2?',
    agentResponse: '4',
    availableTools: [],
  })
  const span2 = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test', spanId: '2', startTime: now, endTime: now }),
    userPrompt: 'What is 3+3?',
    agentResponse: '6',
    availableTools: [],
  })
  const trace = new Trace({ spans: [span1, span2], traceId: 'trace1', sessionId: 'test' })
  return new Session({ traces: [trace], sessionId: 'test' })
}

function sessionWithTools(): Session {
  const now = new Date()
  const toolConfig = new ToolConfig({ name: 'calculator', description: 'Calculate expressions' })
  const agentSpan = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test', spanId: '0', startTime: now, endTime: now }),
    userPrompt: 'Calculate 2+2',
    agentResponse: 'The answer is 4',
    availableTools: [toolConfig],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'test', spanId: '1', startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 'calculator', arguments: { expression: '2+2' } }),
    toolResult: new ToolResult({ content: '4' }),
  })
  const trace = new Trace({ spans: [agentSpan, toolSpan], traceId: 'trace1', sessionId: 'test' })
  return new Session({ traces: [trace], sessionId: 'test' })
}

describe('trace-extractor', () => {
  test('test_trace_extractor_initialization', () => {
    const extractor = new TraceExtractor(EvaluationLevel.Trace)
    expect(extractor.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_extract_trace_level', () => {
    const extractor = new TraceExtractor(EvaluationLevel.Trace)
    const result = extractor.extract(sessionWithConversation()) as TraceLevelInput[]

    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(2)
    expect(result[0]!.agentResponse.text).toBe('4')
    expect(result[1]!.agentResponse.text).toBe('6')
  })

  test('test_extract_trace_level_with_session_history', () => {
    // Test that session history accumulates correctly across turns.
    const extractor = new TraceExtractor(EvaluationLevel.Trace)
    const result = extractor.extract(sessionWithConversation()) as TraceLevelInput[]

    expect(result).toHaveLength(2)
    // Second turn should have history of first turn
    expect(result[1]!.agentResponse.text).toBe('6')
    expect(result[1]!.sessionHistory).toHaveLength(3)
    const history = result[1]!.sessionHistory as UserMessage[]
    const text = (message: UserMessage): unknown => (message.content[0] as TextContent).text
    expect(history[0]!.role).toBe(Role.User)
    expect(text(history[0]!)).toBe('What is 2+2?')
    expect(history[1]!.role).toBe(Role.Assistant)
    expect(text(history[1]!)).toBe('4')
    expect(history[2]!.role).toBe(Role.User)
    expect(text(history[2]!)).toBe('What is 3+3?')
  })

  test('test_extract_tool_level', () => {
    const extractor = new TraceExtractor(EvaluationLevel.ToolCall)
    const result = extractor.extract(sessionWithTools()) as ToolLevelInput[]

    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(1)
    expect(result[0]!.toolExecutionDetails.toolCall.name).toBe('calculator')
    expect(result[0]!.toolExecutionDetails.toolCall.arguments).toEqual({ expression: '2+2' })
    expect(result[0]!.toolExecutionDetails.toolResult.content).toBe('4')
  })

  test('test_extract_session_level', () => {
    const extractor = new TraceExtractor(EvaluationLevel.Session)
    const result = extractor.extract(sessionWithConversation()) as SessionLevelInput

    expect(result).not.toBeInstanceOf(Array)
    expect(result.sessionHistory).toHaveLength(2)
    expect(result.sessionHistory[0]!.userPrompt.text).toBe('What is 2+2?')
    expect(result.sessionHistory[0]!.agentResponse.text).toBe('4')
    expect(result.sessionHistory[1]!.userPrompt.text).toBe('What is 3+3?')
    expect(result.sessionHistory[1]!.agentResponse.text).toBe('6')
  })

  test('test_extract_raises_on_invalid_session_type', () => {
    const extractor = new TraceExtractor(EvaluationLevel.Trace)

    expect(() => extractor.extract(['not', 'a', 'session'] as unknown as Session)).toThrow(/Expected Session object/)
  })

  test('test_extract_raises_on_unsupported_level', () => {
    const extractor = new TraceExtractor('INVALID_LEVEL' as EvaluationLevel)
    expect(() => extractor.extract(new Session({ traces: [], sessionId: 'test' }))).toThrow(
      /Unsupported evaluation level/,
    )
  })

  test('test_composability_multiple_extractors', () => {
    // Test that multiple extractors can be composed for different purposes.
    const traceExtractor = new TraceExtractor(EvaluationLevel.Trace)
    const sessionExtractor = new TraceExtractor(EvaluationLevel.Session)

    const traceResult = traceExtractor.extract(sessionWithConversation()) as TraceLevelInput[]
    const sessionResult = sessionExtractor.extract(sessionWithConversation()) as SessionLevelInput

    expect(traceResult).toHaveLength(2)
    expect(sessionResult.sessionHistory).toHaveLength(2)
  })

  test('test_extract_empty_session_trace_level', () => {
    const extractor = new TraceExtractor(EvaluationLevel.Trace)
    const session = new Session({ traces: [], sessionId: 'test' })

    const result = extractor.extract(session) as TraceLevelInput[]

    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(0)
  })

  test('test_extract_empty_session_tool_level', () => {
    const extractor = new TraceExtractor(EvaluationLevel.ToolCall)
    const session = new Session({ traces: [], sessionId: 'test' })

    const result = extractor.extract(session) as ToolLevelInput[]

    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(0)
  })
})
