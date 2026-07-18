import type * as StrandsSdk from '@strands-agents/sdk'
import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import {
  AgentInvocationSpan,
  EvaluationLevel,
  Session,
  SpanInfo,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  Trace,
} from '../types/trace.js'
import { CorrectnessEvaluator, CorrectnessReferenceScore, CorrectnessScore } from './correctness-evaluator.js'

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
  const spanInfo = new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now })
  const toolConfig = new ToolConfig({ name: 'calculator', description: 'Evaluate mathematical expressions' })
  const agentSpan = new AgentInvocationSpan({
    spanInfo,
    userPrompt: 'What is 2 + 2?',
    agentResponse: 'The answer is 4.',
    availableTools: [toolConfig],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'calculator', arguments: { expression: '2+2' }, toolCallId: '1' }),
    toolResult: new ToolResult({ content: '4', toolCallId: '1' }),
  })
  const trace = new Trace({ spans: [agentSpan, toolSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return { input: 'What is 2 + 2?', actualOutput: 'The answer is 4.', actualTrajectory: session, name: 'test' }
}

function evaluationDataWithReference(): EvaluationData {
  return {
    ...evaluationData(),
    expectedAssertion: 'The agent should return the correct answer of 4.',
    name: 'test-reference',
  }
}

// Sanity: Agent is mocked
void Agent

describe('CorrectnessEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new CorrectnessEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.referenceSystemPrompt).not.toBeNull()
    expect(evaluator.systemPrompt).not.toBe(evaluator.referenceSystemPrompt)
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new CorrectnessEvaluator({
      version: 'v0',
      model: 'gpt-4',
      systemPrompt: 'Custom',
      referenceSystemPrompt: 'Custom reference',
    })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
    expect(evaluator.referenceSystemPrompt).toBe('Custom reference')
  })

  test('test_has_reference_true', () => {
    const evaluator = new CorrectnessEvaluator()
    expect(
      (evaluator as unknown as { hasReference(d: EvaluationData): boolean }).hasReference(
        evaluationDataWithReference(),
      ),
    ).toBe(true)
  })

  test('test_has_reference_false', () => {
    const evaluator = new CorrectnessEvaluator()
    expect((evaluator as unknown as { hasReference(d: EvaluationData): boolean }).hasReference(evaluationData())).toBe(
      false,
    )
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response correctly states 2+2=4',
      score: CorrectnessScore.PerfectlyCorrect,
    }
    const evaluator = new CorrectnessEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response correctly states 2+2=4')
    expect(result[0]!.label).toBe(CorrectnessScore.PerfectlyCorrect)
  })

  test.each([
    [CorrectnessScore.PerfectlyCorrect, 1.0, true],
    [CorrectnessScore.PartiallyCorrect, 0.5, false],
    [CorrectnessScore.Incorrect, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new CorrectnessEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_with_reference', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The agent response matches the expected answer of 4',
      verdict: CorrectnessReferenceScore.Correct,
    }
    const evaluator = new CorrectnessEvaluator()
    const result = await evaluator.evaluate(evaluationDataWithReference())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The agent response matches the expected answer of 4')
    expect(result[0]!.label).toBe(CorrectnessReferenceScore.Correct)
  })

  test.each([
    [CorrectnessReferenceScore.Correct, 1.0, true],
    [CorrectnessReferenceScore.Incorrect, 0.0, false],
  ] as const)('test_reference_score_mapping[%s]', async (verdict, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', verdict }
    const evaluator = new CorrectnessEvaluator()
    const result = await evaluator.evaluate(evaluationDataWithReference())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(verdict)
  })
})
