import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { AgentInvocationSpan, EvaluationLevel, Session, SpanInfo, Trace } from '../types/trace.js'
import { CoherenceEvaluator, CoherenceRating, CoherenceScore } from './coherence-evaluator.js'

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
  const agentSpan = new AgentInvocationSpan({
    spanInfo,
    userPrompt: 'Explain why the sky is blue.',
    agentResponse: 'The sky appears blue due to Rayleigh scattering of sunlight by the atmosphere.',
    availableTools: [],
  })
  const trace = new Trace({ spans: [agentSpan], traceId: 'trace1', sessionId: 'test-session' })
  const session = new Session({ traces: [trace], sessionId: 'test-session' })
  return {
    input: 'Explain why the sky is blue.',
    actualOutput: 'The sky appears blue due to Rayleigh scattering of sunlight by the atmosphere.',
    actualTrajectory: session,
    name: 'test',
  }
}

class CoherenceHarness extends CoherenceEvaluator {
  formatPromptPublic(input: Parameters<CoherenceEvaluator['formatPrompt']>[0]): string {
    return this.formatPrompt(input)
  }
  getLastTurnPublic(data: EvaluationData): ReturnType<CoherenceEvaluator['getLastTurn']> {
    return this.getLastTurn(data)
  }
  extractUserPromptPublic(input: Parameters<CoherenceEvaluator['extractUserPrompt']>[0]): string {
    return this.extractUserPrompt(input)
  }
}

describe('CoherenceEvaluator', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new CoherenceEvaluator()
    expect(evaluator.version).toBe('v0')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.evaluationLevel).toBe(EvaluationLevel.Trace)
  })

  test('test_init_with_custom_values', () => {
    const evaluator = new CoherenceEvaluator({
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
      reasoning: 'The response is logically coherent with no contradictions',
      score: CoherenceScore.CompletelyYes,
    }
    const evaluator = new CoherenceEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(1.0)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('The response is logically coherent with no contradictions')
    expect(result[0]!.label).toBe(CoherenceScore.CompletelyYes)
  })

  test.each([
    [CoherenceScore.NotAtAll, 0.0, false],
    [CoherenceScore.NotGenerally, 0.25, false],
    [CoherenceScore.NeutralMixed, 0.5, true],
    [CoherenceScore.GenerallyYes, 0.75, true],
    [CoherenceScore.CompletelyYes, 1.0, true],
  ] as const)('test_score_mapping[%s]', async (score, expectedValue, expectedPass) => {
    sdkMocks.structuredOutput = { reasoning: 'Test reasoning', score }
    const evaluator = new CoherenceEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(expectedValue)
    expect(result[0]!.testPass).toBe(expectedPass)
    expect(result[0]!.label).toBe(score)
  })

  test('test_coherence_score_enum_values', () => {
    expect(CoherenceScore.NotAtAll).toBe('Not At All')
    expect(CoherenceScore.NotGenerally).toBe('Not Generally')
    expect(CoherenceScore.NeutralMixed).toBe('Neutral/Mixed')
    expect(CoherenceScore.GenerallyYes).toBe('Generally Yes')
    expect(CoherenceScore.CompletelyYes).toBe('Completely Yes')
  })

  test('test_score_mapping_completeness', () => {
    const evaluator = new CoherenceEvaluator()
    for (const score of Object.values(CoherenceScore)) {
      expect(evaluator.scoreMapping[score]).toBeDefined()
    }
  })

  test('test_evaluate_with_contradictory_response', async () => {
    const data = evaluationData()
    ;(data.actualTrajectory as Session).traces[0]!.spans[0] = new AgentInvocationSpan({
      spanInfo: (data.actualTrajectory as Session).traces[0]!.spans[0]!.spanInfo,
      userPrompt: 'Explain why the sky is blue.',
      agentResponse: 'Exercise is good for health. However, exercise is bad for health.',
      availableTools: [],
    })
    sdkMocks.structuredOutput = {
      reasoning: 'The response contains contradictions about exercise',
      score: CoherenceScore.NotAtAll,
    }
    const evaluator = new CoherenceEvaluator()
    const result = await evaluator.evaluate(data)
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.label).toBe(CoherenceScore.NotAtAll)
  })

  test('test_evaluate_with_reasoning_gaps', async () => {
    sdkMocks.structuredOutput = {
      reasoning: 'The response has some logical gaps but the main point is clear',
      score: CoherenceScore.GenerallyYes,
    }
    const evaluator = new CoherenceEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.75)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.label).toBe(CoherenceScore.GenerallyYes)
  })

  test('test_coherence_rating_model', () => {
    const rating = CoherenceRating.parse({
      reasoning: 'This is a test reasoning with less than 250 words',
      score: CoherenceScore.CompletelyYes,
    })
    expect(rating.reasoning).toBe('This is a test reasoning with less than 250 words')
    expect(rating.score).toBe(CoherenceScore.CompletelyYes)
  })

  test('test_get_last_turn_with_empty_trajectory', () => {
    const evaluator = new CoherenceHarness()
    const trace = new Trace({ spans: [], traceId: 'trace1', sessionId: 'test-session' })
    const session = new Session({ traces: [trace], sessionId: 'test-session' })
    const data: EvaluationData = { input: 'Test', actualOutput: 'Test', actualTrajectory: session, name: 'test' }
    expect(() => evaluator.getLastTurnPublic(data)).toThrow(/No turn-level inputs could be parsed/)
  })

  test('test_format_prompt_includes_conversation_history', () => {
    const evaluator = new CoherenceHarness()
    const data = evaluationData()
    const parsedInput = evaluator.getLastTurnPublic(data)
    const formattedPrompt = evaluator.formatPromptPublic(parsedInput)
    expect(formattedPrompt).toContain('Target turn to evaluate:')
    expect(formattedPrompt).toContain('User:')
    expect(formattedPrompt).toContain('Assistant:')
    expect(formattedPrompt).toContain(data.input as string)
    expect(formattedPrompt).toContain(data.actualOutput as string)
  })

  test('test_extract_user_prompt_with_session_history', () => {
    const evaluator = new CoherenceHarness()
    const now = new Date()
    const spanInfo = new SpanInfo({ sessionId: 'test-session', startTime: now, endTime: now })
    const agentSpan = new AgentInvocationSpan({
      spanInfo,
      userPrompt: 'Test prompt',
      agentResponse: 'Test response',
      availableTools: [],
    })
    const trace = new Trace({ spans: [agentSpan], traceId: 'trace1', sessionId: 'test-session' })
    const session = new Session({ traces: [trace], sessionId: 'test-session' })
    const data: EvaluationData = {
      input: 'Test prompt',
      actualOutput: 'Test response',
      actualTrajectory: session,
      name: 'test',
    }
    const parsedInput = evaluator.getLastTurnPublic(data)
    expect(evaluator.extractUserPromptPublic(parsedInput)).toBe('Test prompt')
  })

  test.each([
    [null, null],
    ['gpt-4', 'gpt-4'],
    ['us.anthropic.claude-sonnet-4-20250514-v1:0', 'us.anthropic.claude-sonnet-4-20250514-v1:0'],
  ] as const)('test_init_with_different_models[%s]', (modelInput, expectedModel) => {
    const evaluator = new CoherenceEvaluator({ model: modelInput })
    expect(evaluator.model).toBe(expectedModel)
  })

  test('test_system_prompt_contains_evaluation_criteria', () => {
    const evaluator = new CoherenceEvaluator()
    expect(evaluator.systemPrompt).toContain('Self-contradictions')
    expect(evaluator.systemPrompt).toContain('Logic gaps or errors')
    expect(evaluator.systemPrompt).toContain('Soundness of reasoning')
    expect(evaluator.systemPrompt).toContain('Logical cohesion vs correctness')
    expect(evaluator.systemPrompt).toContain('Relevance of logical reasoning')
    expect(evaluator.systemPrompt).toContain('Not At All')
    expect(evaluator.systemPrompt).toContain('Not Generally')
    expect(evaluator.systemPrompt).toContain('Neutral/Mixed')
    expect(evaluator.systemPrompt).toContain('Generally Yes')
    expect(evaluator.systemPrompt).toContain('Completely Yes')
    expect(evaluator.systemPrompt).toContain('tool output ALWAYS takes priority')
  })
})
