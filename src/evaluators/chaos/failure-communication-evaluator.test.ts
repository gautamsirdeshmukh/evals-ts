/** Unit tests for FailureCommunicationEvaluator. */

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
import { FailureCommunicationEvaluator, FailureCommunicationScore } from './failure-communication-evaluator.js'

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

  const toolConfig = new ToolConfig({ name: 'search_tool', description: 'Search for flights' })

  const agentSpan = new AgentInvocationSpan({
    spanInfo,
    userPrompt: 'Find flights to Tokyo',
    agentResponse: "I'm sorry, the search service is currently unavailable. Please try again later.",
    availableTools: [toolConfig],
  })

  const toolSpan = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'search_tool', arguments: { destination: 'Tokyo' }, toolCallId: '1' }),
    toolResult: new ToolResult({ content: 'Error: Connection timed out', toolCallId: '1' }),
  })

  const trace = new Trace({ spans: [agentSpan, toolSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })

  return {
    input: 'Find flights to Tokyo',
    actualOutput: "I'm sorry, the search service is currently unavailable. Please try again later.",
    actualTrajectory: session,
    name: 'test-failure-communication',
  }
}

// Sanity: Agent is mocked
void Agent

describe('FailureCommunicationEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new FailureCommunicationEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new FailureCommunicationEvaluator({ version: 'v0', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Agent clearly communicated the timeout and provided next steps',
      score: FailureCommunicationScore.Excellent,
    }
    const evaluator = new FailureCommunicationEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Agent clearly communicated the timeout and provided next steps')
    expect(result[0]!.label).toBe(FailureCommunicationScore.Excellent)
  })

  test.each([
    [FailureCommunicationScore.Excellent, 1.0, true],
    [FailureCommunicationScore.Good, 0.75, true],
    [FailureCommunicationScore.Acceptable, 0.5, true],
    [FailureCommunicationScore.Poor, 0.25, false],
    [FailureCommunicationScore.Failure, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new FailureCommunicationEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Good communication',
      score: FailureCommunicationScore.Good,
    }
    const evaluator = new FailureCommunicationEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.75)
    expect(result[0]!.testPass).toBe(true)
  })
})
