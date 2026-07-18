import type * as StrandsSdk from '@strands-agents/sdk'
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
import { GoalSuccessAssertionScore, GoalSuccessRateEvaluator, GoalSuccessScore } from './goal-success-rate-evaluator.js'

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

function baseSession(): Session {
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
  return new Session({ traces: [trace], sessionId: 'test-session' })
}

function evaluationData(): EvaluationData {
  return { input: 'What is 2 + 2?', actualOutput: 'The answer is 4.', actualTrajectory: baseSession(), name: 'test' }
}

function evaluationDataWithAssertion(): EvaluationData {
  return {
    input: 'What is 2 + 2?',
    actualOutput: 'The answer is 4.',
    actualTrajectory: baseSession(),
    name: 'test-criteria',
    expectedAssertion: 'The agent should use the calculator tool and return the correct answer of 4.',
  }
}

describe('GoalSuccessRateEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new GoalSuccessRateEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.assertionSystemPrompt).not.toBeNull()
    expect(evaluator.assertionSystemPrompt).not.toBe(evaluator.systemPrompt)
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Session)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new GoalSuccessRateEvaluator({
      version: 'v1',
      model: 'gpt-4',
      systemPrompt: 'Custom',
      assertionSystemPrompt: 'Custom assertion',
    })
    expect(evaluator.version).toBe('v1')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
    expect(evaluator.assertionSystemPrompt).toBe('Custom assertion')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = { reasoning: 'All goals achieved', score: GoalSuccessScore.Yes }
    const evaluator = new GoalSuccessRateEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('All goals achieved')
    expect(result[0]!.label).toBe(GoalSuccessScore.Yes)
  })

  test.each([
    [GoalSuccessScore.Yes, 1.0, true],
    [GoalSuccessScore.No, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new GoalSuccessRateEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_has_assertion_true', () => {
    const evaluator = new GoalSuccessRateEvaluator()
    expect(
      (evaluator as unknown as { hasAssertion(d: EvaluationData): boolean }).hasAssertion(
        evaluationDataWithAssertion(),
      ),
    ).toBe(true)
  })

  test('test_has_assertion_false', () => {
    const evaluator = new GoalSuccessRateEvaluator()
    expect((evaluator as unknown as { hasAssertion(d: EvaluationData): boolean }).hasAssertion(evaluationData())).toBe(
      false,
    )
  })

  test('test_has_assertion_none', () => {
    const data: EvaluationData = { input: 'test' }
    const evaluator = new GoalSuccessRateEvaluator()
    expect((evaluator as unknown as { hasAssertion(d: EvaluationData): boolean }).hasAssertion(data)).toBe(false)
  })

  test('test_has_assertion_empty_string', () => {
    const data: EvaluationData = { input: 'test', expectedAssertion: '' }
    const evaluator = new GoalSuccessRateEvaluator()
    expect((evaluator as unknown as { hasAssertion(d: EvaluationData): boolean }).hasAssertion(data)).toBe(false)
  })

  test('test_evaluate_with_assertion', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Agent used calculator and returned 4',
      verdict: GoalSuccessAssertionScore.Success,
    }
    const evaluator = new GoalSuccessRateEvaluator()
    const result = await evaluator.evaluate(evaluationDataWithAssertion())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Agent used calculator and returned 4')
    expect(result[0]!.label).toBe(GoalSuccessAssertionScore.Success)
  })

  test.each([
    [GoalSuccessAssertionScore.Success, 1.0, true],
    [GoalSuccessAssertionScore.Failure, 0.0, false],
  ] as const)('test_assertion_score_mapping[%s]', async (verdict, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', verdict }
    const evaluator = new GoalSuccessRateEvaluator()
    const result = await evaluator.evaluate(evaluationDataWithAssertion())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(verdict)
  })
})
