/** Unit tests for PartialCompletionEvaluator. */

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
import { PartialCompletionEvaluator } from './partial-completion-evaluator.js'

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
    new ToolConfig({ name: 'booking_tool', description: 'Book a flight' }),
  ]

  const agentSpan = new AgentInvocationSpan({
    spanInfo,
    userPrompt: 'Find and book a flight to Tokyo',
    agentResponse: "I found flights but couldn't complete the booking due to a service error.",
    availableTools: toolConfigs,
  })

  const toolSpanSuccess = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'search_tool', arguments: { destination: 'Tokyo' }, toolCallId: '1' }),
    toolResult: new ToolResult({ content: '[{"flight": "AA100", "price": 800}]', toolCallId: '1' }),
  })

  const toolSpanFailure = new ToolExecutionSpan({
    spanInfo,
    toolCall: new ToolCall({ name: 'booking_tool', arguments: { flight: 'AA100' }, toolCallId: '2' }),
    toolResult: new ToolResult({ content: 'Error: Service unavailable', toolCallId: '2' }),
  })

  const trace = new Trace({
    spans: [agentSpan, toolSpanSuccess, toolSpanFailure],
    traceId: 'trace1',
    sessionId: 'test-session',
  })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })

  return {
    input: 'Find and book a flight to Tokyo',
    actualOutput: "I found flights but couldn't complete the booking due to a service error.",
    actualTrajectory: session,
    name: 'test-partial-completion',
  }
}

// Sanity: Agent is mocked
void Agent

describe('PartialCompletionEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new PartialCompletionEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new PartialCompletionEvaluator({ version: 'v0', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'Search succeeded but booking failed — user got flight info but no reservation',
      completionPercentage: 0.4,
    }
    const evaluator = new PartialCompletionEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.4)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.reason).toBe('Search succeeded but booking failed — user got flight info but no reservation')
    expect(result[0]!.label).toBe('0.40')
  })

  test.each([
    [0.0, false],
    [0.49, false],
    [0.5, true],
    [1.0, true],
  ] as const)('test_pass_threshold[%s]', async (completion, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', completionPercentage: completion }
    const evaluator = new PartialCompletionEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result[0]!.score).toBe(completion)
    expect(result[0]!.testPass).toBe(expectedPass)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = { reasoning: 'Partial completion', completionPercentage: 0.6 }
    const evaluator = new PartialCompletionEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.6)
    expect(result[0]!.testPass).toBe(true)
  })
})
