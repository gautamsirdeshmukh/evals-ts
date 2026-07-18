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
import { InstructionFollowingEvaluator, InstructionFollowingScore } from './instruction-following-evaluator.js'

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
  const userMsg = new UserMessage({
    content: [new TextContent({ text: 'Summarize this text in one sentence: The quick brown fox.' })],
  })
  const assistantMsg = new AssistantMessage({
    content: [
      new ToolCallContent({ name: 'summarize', arguments: { text: 'The quick brown fox.' }, toolCallId: 'call_1' }),
    ],
  })
  const inferenceSpan = new InferenceSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    messages: [userMsg, assistantMsg],
  })
  const toolSpan = new ToolExecutionSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    toolCall: new ToolCall({ name: 'summarize', arguments: { text: 'The quick brown fox.' }, toolCallId: 'call_1' }),
    toolResult: new ToolResult({ content: 'A fox jumps quickly.', toolCallId: 'call_1' }),
  })
  const agentSpan = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now }),
    userPrompt: 'Summarize this text in one sentence: The quick brown fox.',
    agentResponse: 'A fox jumps quickly.',
    availableTools: [],
  })
  const trace = new Trace({ spans: [inferenceSpan, toolSpan, agentSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return {
    input: 'Summarize this text in one sentence: The quick brown fox.',
    actualOutput: 'A fox jumps quickly.',
    actualTrajectory: session,
    name: 'test',
  }
}

describe('InstructionFollowingEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new InstructionFollowingEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new InstructionFollowingEvaluator({ version: 'v0', model: 'gpt-4', systemPrompt: 'Custom' })
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.systemPrompt).toBe('Custom')
  })

  test('test_evaluate_instructions_followed', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response summarizes the text in one sentence as requested',
      score: InstructionFollowingScore.Yes,
    }
    const evaluator = new InstructionFollowingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response summarizes the text in one sentence as requested')
    expect(result[0]!.label).toBe(InstructionFollowingScore.Yes)
  })

  test('test_evaluate_instructions_not_followed', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response does not follow the one-sentence constraint',
      score: InstructionFollowingScore.No,
    }
    const evaluator = new InstructionFollowingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.label).toBe(InstructionFollowingScore.No)
  })

  test.each([
    [InstructionFollowingScore.Yes, 1.0, true],
    [InstructionFollowingScore.No, 0.0, false],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test', score }
    const evaluator = new InstructionFollowingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_evaluate_async', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response summarizes the text in one sentence as requested',
      score: InstructionFollowingScore.Yes,
    }
    const evaluator = new InstructionFollowingEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
  })
})
