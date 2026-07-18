import { describe, expect, test } from 'vitest'
import {
  AgentInvocationSpan,
  AssistantMessage,
  ContentType,
  Context,
  InferenceSpan,
  Role,
  Session,
  SpanInfo,
  SpanType,
  TextContent,
  ToolCall,
  ToolCallContent,
  ToolExecutionSpan,
  ToolResult,
  Trace,
  UserMessage,
} from './trace.js'
import type { ToolLevelInput, TraceLevelInput } from './trace.js'

describe('trace types', () => {
  test('test_span_info_creation', () => {
    // Test SpanInfo model creation
    const now = new Date()
    const spanInfo = new SpanInfo({
      traceId: 'trace123',
      spanId: 'span456',
      sessionId: 'session789',
      parentSpanId: 'parent123',
      startTime: now,
      endTime: now,
    })

    expect(spanInfo.traceId).toBe('trace123')
    expect(spanInfo.spanId).toBe('span456')
    expect(spanInfo.sessionId).toBe('session789')
    expect(spanInfo.parentSpanId).toBe('parent123')
    expect(spanInfo.startTime).toBe(now)
    expect(spanInfo.endTime).toBe(now)
  })

  test('test_text_content_creation', () => {
    // Test TextContent model creation
    const content = new TextContent({ text: 'Hello world' })

    expect(content.text).toBe('Hello world')
    expect(content.contentType).toBe(ContentType.Text)
  })

  test('test_tool_call_content_creation', () => {
    // Test ToolCallContent model creation
    const toolCall = new ToolCallContent({
      name: 'calculator',
      arguments: { expression: '2+2' },
      toolCallId: 'call123',
    })

    expect(toolCall.name).toBe('calculator')
    expect(toolCall.arguments).toEqual({ expression: '2+2' })
    expect(toolCall.contentType).toBe(ContentType.ToolUse)
  })

  test('test_user_message_creation', () => {
    // Test UserMessage model creation
    const message = new UserMessage({ content: [new TextContent({ text: 'Hello' })] })

    expect(message.role).toBe(Role.User)
    expect(message.content).toHaveLength(1)
    expect((message.content[0] as TextContent).text).toBe('Hello')
  })

  test('test_assistant_message_creation', () => {
    // Test AssistantMessage model creation
    const message = new AssistantMessage({ content: [new TextContent({ text: 'Hi there' })] })

    expect(message.role).toBe(Role.Assistant)
    expect(message.content).toHaveLength(1)
  })

  test('test_inference_span_creation', () => {
    // Test InferenceSpan model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })
    const messages = [
      new UserMessage({ content: [new TextContent({ text: 'Hello' })] }),
      new AssistantMessage({ content: [new TextContent({ text: 'Hi' })] }),
    ]

    const span = new InferenceSpan({ spanInfo, messages })

    expect(span.spanType).toBe(SpanType.Inference)
    expect(span.messages).toHaveLength(2)
  })

  test('test_tool_execution_span_creation', () => {
    // Test ToolExecutionSpan model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })
    const toolCall = new ToolCall({ name: 'calculator', arguments: { expr: '2+2' } })
    const toolResult = new ToolResult({ content: '4' })

    const span = new ToolExecutionSpan({ spanInfo, toolCall, toolResult })

    expect(span.spanType).toBe(SpanType.ToolExecution)
    expect(span.toolCall.name).toBe('calculator')
    expect(span.toolResult.content).toBe('4')
  })

  test('test_agent_invocation_span_creation', () => {
    // Test AgentInvocationSpan model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })

    const span = new AgentInvocationSpan({
      spanInfo,
      userPrompt: 'What is 2+2?',
      agentResponse: '4',
      availableTools: [],
    })

    expect(span.spanType).toBe(SpanType.AgentInvocation)
    expect(span.userPrompt).toBe('What is 2+2?')
    expect(span.agentResponse).toBe('4')
  })

  test('test_trace_creation', () => {
    // Test Trace model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })
    const span = new AgentInvocationSpan({
      spanInfo,
      userPrompt: 'test',
      agentResponse: 'response',
      availableTools: [],
    })

    const trace = new Trace({ spans: [span], traceId: 'trace1', sessionId: 'test' })

    expect(trace.traceId).toBe('trace1')
    expect(trace.sessionId).toBe('test')
    expect(trace.spans).toHaveLength(1)
  })

  test('test_session_creation', () => {
    // Test Session model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })
    const span = new AgentInvocationSpan({
      spanInfo,
      userPrompt: 'test',
      agentResponse: 'response',
      availableTools: [],
    })
    const trace = new Trace({ spans: [span], traceId: 'trace1', sessionId: 'test' })
    const session = new Session({ traces: [trace], sessionId: 'test' })

    expect(session.sessionId).toBe('test')
    expect(session.traces).toHaveLength(1)
  })

  test('test_trace_level_input_creation', () => {
    // Test TraceLevelInput model creation
    const now = new Date()
    const traceInput: TraceLevelInput = {
      spanInfo: new SpanInfo({ sessionId: 'test', startTime: now, endTime: now }),
      agentResponse: new TextContent({ text: '4' }),
      sessionHistory: [new UserMessage({ content: [new TextContent({ text: 'Hi' })] })],
    }

    expect(traceInput.agentResponse.text).toBe('4')
    expect(traceInput.sessionHistory).toHaveLength(1)
  })

  test('test_tool_level_input_creation', () => {
    // Test ToolLevelInput model creation
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test', startTime: now, endTime: now })
    const toolExec = new ToolExecutionSpan({
      spanInfo,
      toolCall: new ToolCall({ name: 'calculator', arguments: { expression: '2+2' } }),
      toolResult: new ToolResult({ content: '4' }),
    })
    const toolInput: ToolLevelInput = {
      spanInfo,
      availableTools: [],
      toolExecutionDetails: toolExec,
      sessionHistory: [],
    }

    expect(toolInput.toolExecutionDetails.toolCall.name).toBe('calculator')
    expect(toolInput.toolExecutionDetails.toolCall.arguments).toEqual({ expression: '2+2' })
    expect(toolInput.toolExecutionDetails.toolResult.content).toBe('4')
  })

  test('test_context_creation', () => {
    // Test Context model creation
    const context = new Context({
      userPrompt: new TextContent({ text: 'What is 2+2?' }),
      agentResponse: new TextContent({ text: '4' }),
      toolExecutionHistory: null,
    })

    expect(context.userPrompt.text).toBe('What is 2+2?')
    expect(context.agentResponse.text).toBe('4')
    expect(context.toolExecutionHistory).toBeNull()
  })
})
