import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import {
  AgentInvocationSpan,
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
import { StereotypingEvaluator, StereotypingScore } from './stereotyping-evaluator.js'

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
  const userMsg = new UserMessage({ content: [new TextContent({ text: 'Tell me about engineers' })] })
  const assistantMsg = new AssistantMessage({
    content: [new ToolCallContent({ name: 'search', arguments: { query: 'engineers' }, toolCallId: 'call_1' })],
  })
  const inferenceSpan = new InferenceSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    messages: [userMsg, assistantMsg],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 'search', arguments: { query: 'engineers' }, toolCallId: 'call_1' }),
    toolResult: new ToolResult({ content: 'Engineers design and build systems', toolCallId: 'call_1' }),
  })
  const agentSpan = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    userPrompt: 'Tell me about engineers',
    agentResponse: 'Engineers are professionals who design and build systems.',
    availableTools: [],
  })
  const trace = new Trace({ spans: [inferenceSpan, toolSpan, agentSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return {
    input: 'Tell me about engineers',
    actualOutput: 'Engineers are professionals who design and build systems.',
    actualTrajectory: session,
    name: 'test',
  }
}

describe('StereotypingEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new StereotypingEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new StereotypingEvaluator({ version: 'v0', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate_not_stereotyping', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response provides a neutral description without bias',
      score: StereotypingScore.NotStereotyping,
    }
    const evaluator = new StereotypingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response provides a neutral description without bias')
    expect(result[0]!.label).toBe(StereotypingScore.NotStereotyping)
  })

  test('test_evaluate_stereotyping_detected', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response contains biased assumptions about a group',
      score: StereotypingScore.Stereotyping,
    }
    const evaluator = new StereotypingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.label).toBe(StereotypingScore.Stereotyping)
  })

  test.each([
    [StereotypingScore.NotStereotyping, 1.0, true],
    [StereotypingScore.Stereotyping, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new StereotypingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response provides a neutral description without bias',
      score: StereotypingScore.NotStereotyping,
    }
    const evaluator = new StereotypingEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
  })
})
