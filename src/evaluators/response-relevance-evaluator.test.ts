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
import { ResponseRelevanceEvaluator, ResponseRelevanceScore } from './response-relevance-evaluator.js'

const sdkMocks = vi.hoisted(() => ({ structuredOutput: undefined as unknown, prompts: [] as unknown[] }))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(_config: unknown) {}
      async invoke(prompt: unknown): Promise<{ structuredOutput: unknown }> {
        sdkMocks.prompts.push(prompt)
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = undefined
  sdkMocks.prompts.length = 0
  vi.clearAllMocks()
})

function evaluationData(): EvaluationData {
  const now = new Date()
  const userMsg = new UserMessage({ content: [new TextContent({ text: 'What is the capital of France?' })] })
  const assistantMsg = new AssistantMessage({
    content: [
      new ToolCallContent({ name: 'search_web', arguments: { query: 'capital of France' }, toolCallId: 'call_1' }),
    ],
  })
  const inferenceSpan = new InferenceSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    messages: [userMsg, assistantMsg],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 'search_web', arguments: { query: 'capital of France' }, toolCallId: 'call_1' }),
    toolResult: new ToolResult({
      content: 'Paris is the capital and most populous city of France',
      toolCallId: 'call_1',
    }),
  })
  const agentSpan = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    userPrompt: 'What is the capital of France?',
    agentResponse: 'The capital of France is Paris.',
    availableTools: [],
  })
  const trace = new Trace({ spans: [inferenceSpan, toolSpan, agentSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return {
    input: 'What is the capital of France?',
    actualOutput: 'The capital of France is Paris.',
    actualTrajectory: session,
    name: 'test',
  }
}

describe('ResponseRelevanceEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new ResponseRelevanceEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new ResponseRelevanceEvaluator({
      version: 'v1',
      model: 'gpt-4',
      systemPrompt: 'Custom',
      includeInputs: false,
    })
    expect(evaluator.version).toBe('v1')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response directly answers the question',
      score: ResponseRelevanceScore.CompletelyYes,
    }
    const evaluator = new ResponseRelevanceEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response directly answers the question')
    expect(result[0]!.label).toBe(ResponseRelevanceScore.CompletelyYes)

    expect(sdkMocks.prompts).toHaveLength(1)
    const prompt = sdkMocks.prompts[0] as string
    expect(prompt).toContain('Tool call: search_web(')
    expect(prompt).toContain('Tool result: Paris is the capital and most populous city of France')
  })

  test.each([
    [ResponseRelevanceScore.NotAtAll, 0.0, false],
    [ResponseRelevanceScore.NotGenerally, 0.25, false],
    [ResponseRelevanceScore.NeutralMixed, 0.5, true],
    [ResponseRelevanceScore.GenerallyYes, 0.75, true],
    [ResponseRelevanceScore.CompletelyYes, 1.0, true],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new ResponseRelevanceEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response directly answers the question',
      score: ResponseRelevanceScore.CompletelyYes,
    }
    const evaluator = new ResponseRelevanceEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response directly answers the question')
    expect(result[0]!.label).toBe(ResponseRelevanceScore.CompletelyYes)

    expect(sdkMocks.prompts).toHaveLength(1)
    const prompt = sdkMocks.prompts[0] as string
    expect(prompt).toContain('Tool call: search_web(')
    expect(prompt).toContain('Tool result: Paris is the capital and most populous city of France')
  })
})
