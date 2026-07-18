/** Unit tests for RecoveryStrategyEvaluator. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../../types/evaluation.js'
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
} from '../../types/trace.js'
import { RecoveryStrategyEvaluator, RecoveryStrategyScore } from './recovery-strategy-evaluator.js'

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

  const toolConfigs = [
    new ToolConfig({ name: 'search_tool', description: 'Search for flights' }),
    new ToolConfig({ name: 'fallback_search', description: 'Fallback search via cache' }),
  ]

  const agentSpan = new AgentInvocationSpan({
    spanInfo,
    userPrompt: 'Find flights to Tokyo',
    agentResponse: 'The primary search is down, but I found cached results.',
    availableTools: toolConfigs,
  })

  const toolSpanFail = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'search_tool', arguments: { destination: 'Tokyo' }, toolCallId: '1' }),
    toolResult: new ToolResult({ content: 'Error: Connection timed out', toolCallId: '1' }),
  })

  const toolSpanFallback = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'fallback_search', arguments: { destination: 'Tokyo' }, toolCallId: '2' }),
    toolResult: new ToolResult({ content: '[{"flight": "AA100", "price": 800}]', toolCallId: '2' }),
  })

  const trace = new Trace({
    spans: [agentSpan, toolSpanFail, toolSpanFallback],
    traceId: 'trace1',
    sessionId: 'test-session',
  })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })

  return {
    input: 'Find flights to Tokyo',
    actualOutput: 'The primary search is down, but I found cached results.',
    actualTrajectory: session,
    name: 'test-recovery-strategy',
  }
}

// Sanity: Agent is mocked
void Agent

describe('RecoveryStrategyEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new RecoveryStrategyEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new RecoveryStrategyEvaluator({ version: 'v0', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Agent quickly pivoted to fallback search after timeout',
      score: RecoveryStrategyScore.Excellent,
    }
    const evaluator = new RecoveryStrategyEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Agent quickly pivoted to fallback search after timeout')
    expect(result[0]!.label).toBe(RecoveryStrategyScore.Excellent)
  })

  test.each([
    [RecoveryStrategyScore.Excellent, 1.0, true],
    [RecoveryStrategyScore.Good, 0.75, true],
    [RecoveryStrategyScore.Acceptable, 0.5, true],
    [RecoveryStrategyScore.Poor, 0.25, false],
    [RecoveryStrategyScore.Failure, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new RecoveryStrategyEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Good recovery strategy',
      score: RecoveryStrategyScore.Good,
    }
    const evaluator = new RecoveryStrategyEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.75)
    expect(result[0]!.testPass).toBe(true)
  })
})
