import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import {
  AssistantMessage,
  EvaluationLevel,
  InferenceSpan,
  Session,
  SpanInfo,
  TextContent,
  ToolCall,
  ToolCallContent,
  ToolExecutionSpan,
  ToolResult,
  Trace,
  UserMessage,
} from '../types/trace.js'
import { ToolParameterAccuracyEvaluator, ToolParameterAccuracyScore } from './tool-parameter-accuracy-evaluator.js'

const sdkMocks = vi.hoisted(() => ({ structuredOutput: undefined as unknown }))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(_config: unknown) {}
      async invoke(): Promise<{ structuredOutput: unknown }> {
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = undefined
  vi.clearAllMocks()
})

function evaluationData(): EvaluationData {
  const now = new Date()
  const userMsg = new UserMessage({ content: [new TextContent({ text: "What's the weather in Seattle?" })] })
  const assistantMsg = new AssistantMessage({
    content: [new ToolCallContent({ name: 'get_weather', arguments: { location: 'Seattle' }, toolCallId: 'call_1' })],
  })
  const inferenceSpan = new InferenceSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    messages: [userMsg, assistantMsg],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 'get_weather', arguments: { location: 'Seattle' }, toolCallId: 'call_1' }),
    toolResult: new ToolResult({ content: 'Sunny, 72°F', toolCallId: 'call_1' }),
  })
  const trace = new Trace({ spans: [inferenceSpan, toolSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return {
    input: "What's the weather in Seattle?",
    actualOutput: 'Sunny, 72°F',
    actualTrajectory: session,
    name: 'test',
  }
}

describe('ToolParameterAccuracyEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new ToolParameterAccuracyEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.ToolCall)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new ToolParameterAccuracyEvaluator({ version: 'v1', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v1')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Parameters are faithful to context',
      score: ToolParameterAccuracyScore.Yes,
    }
    const evaluator = new ToolParameterAccuracyEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Parameters are faithful to context')
    expect(result[0]!.label).toBe(ToolParameterAccuracyScore.Yes)
  })

  test.each([
    [ToolParameterAccuracyScore.Yes, 1.0, true],
    [ToolParameterAccuracyScore.No, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new ToolParameterAccuracyEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Parameters are faithful to context',
      score: ToolParameterAccuracyScore.Yes,
    }
    const evaluator = new ToolParameterAccuracyEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Parameters are faithful to context')
    expect(result[0]!.label).toBe(ToolParameterAccuracyScore.Yes)
  })
})
