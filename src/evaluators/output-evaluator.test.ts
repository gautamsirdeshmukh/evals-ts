import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { OutputEvaluator } from './output-evaluator.js'

const sdkMocks = vi.hoisted(() => ({
  structuredOutput: { score: 0.8, testPass: true, reason: 'Mock evaluation result' } as unknown,
  configs: [] as unknown[],
  invokeArgs: [] as { prompt: unknown; options: unknown }[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(config: unknown) {
        sdkMocks.configs.push(config)
      }
      async invoke(prompt: unknown, options: unknown): Promise<{ structuredOutput: unknown }> {
        sdkMocks.invokeArgs.push({ prompt, options })
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = { score: 0.8, testPass: true, reason: 'Mock evaluation result' }
  sdkMocks.configs.length = 0
  sdkMocks.invokeArgs.length = 0
  vi.clearAllMocks()
})

function evaluationData(): EvaluationData {
  return { input: 'What is 2+2?', actualOutput: '4', expectedOutput: '4', name: 'math_test' }
}

describe('OutputEvaluator', () => {
  test('test_output_evaluator__init__with_defaults', () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    expect(evaluator.rubric).toBe('Test rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
  })

  test('test_output_evaluator__init__with_custom_values', () => {
    const customPrompt = 'Custom system prompt'
    const evaluator = new OutputEvaluator({
      rubric: 'Custom rubric',
      model: 'gpt-4',
      systemPrompt: customPrompt,
      includeInputs: false,
    })
    expect(evaluator.rubric).toBe('Custom rubric')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe(customPrompt)
  })

  test('test_output_evaluator_evaluate_with_inputs', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluate(evaluationData())

    // Verify Agent was created with the right system prompt (and no explicit model)
    expect(sdkMocks.configs).toHaveLength(1)
    const config = sdkMocks.configs[0] as { systemPrompt: string; model?: unknown }
    expect(config.systemPrompt).toBe(evaluator.systemPrompt)
    expect(config.model).toBeUndefined()

    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).toContain('<Input>What is 2+2?</Input>')
    expect(prompt).not.toContain('<Trajectory>')
    expect(prompt).not.toContain('<ExpectedTrajectory>')
    expect(prompt).toContain('<Output>4</Output>')
    expect(prompt).toContain('<ExpectedOutput>4</ExpectedOutput>')
    expect(prompt).toContain('<Rubric>Test rubric</Rubric>')

    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.8)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_output_evaluator_evaluate_without_inputs', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const result = await evaluator.evaluate(evaluationData())

    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<Input>')
    expect(prompt).not.toContain('<Trajectory>')
    expect(prompt).not.toContain('<ExpectedTrajectory>')
    expect(prompt).toContain('<Output>4</Output>')
    expect(prompt).toContain('<ExpectedOutput>4</ExpectedOutput>')
    expect(prompt).toContain('<Rubric>Test rubric</Rubric>')

    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.8)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_output_evaluator_evaluate_without_expected_output', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({ input: 'test', actualOutput: 'result' })

    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<ExpectedOutput>')
    expect(prompt).toContain('<Output>result</Output>')
  })

  test('test_output_evaluator_evaluate_missing_actual_output', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluate({ input: 'test', expectedOutput: 'expected' })).rejects.toThrow(
      /Please make sure the task function return the output/,
    )
  })

  test('test_output_evaluator_evaluate_async_with_inputs', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(sdkMocks.configs).toHaveLength(1)
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.8)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Mock evaluation result')
  })

  test('test_output_evaluator_evaluate_async_without_inputs', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.8)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_output_evaluator_evaluate_async_missing_actual_output', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluateAsync({ input: 'test', expectedOutput: 'expected' })).rejects.toThrow(
      /Please make sure the task function return the output/,
    )
  })

  test('test_output_evaluator_default_system_prompt_mentions_environment_state', () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    expect(evaluator.systemPrompt).toContain('<ActualEnvironmentState>')
    expect(evaluator.systemPrompt).toContain('<ExpectedEnvironmentState>')
  })

  test('test_output_evaluator__init__uses_environment_state_defaults_false', () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    expect(evaluator.usesEnvironmentState).toBe(false)
  })

  test('test_output_evaluator_evaluate_includes_environment_state_in_prompt', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', usesEnvironmentState: true })
    await evaluator.evaluate({
      input: 'test',
      actualEnvironmentState: [{ name: 'db', state: { rows: 5 } }],
      expectedEnvironmentState: [{ name: 'db', state: { rows: 5 } }],
    })
    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).toContain('<ActualEnvironmentState>')
    expect(prompt).toContain('<ExpectedEnvironmentState>')
  })

  test('test_output_evaluator_evaluate_environment_state_does_not_require_actual_output', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', usesEnvironmentState: true })
    // Should not raise even though actualOutput is null
    await expect(
      evaluator.evaluate({ input: 'test', actualEnvironmentState: [{ name: 'db', state: { rows: 5 } }] }),
    ).resolves.toHaveLength(1)
  })

  test('test_output_evaluator_evaluate_environment_state_raises_without_actual_state', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', usesEnvironmentState: true })
    await expect(evaluator.evaluate({ input: 'test' })).rejects.toThrow(/environment_state/)
  })

  test('test_output_evaluator_evaluate_excludes_environment_state_by_default', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({
      input: 'test',
      actualOutput: 'result',
      actualEnvironmentState: [{ name: 'db', state: { rows: 5 } }],
    })
    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<ActualEnvironmentState>')
  })

  test('test_output_evaluator_evaluate_async_includes_environment_state', async () => {
    const evaluator = new OutputEvaluator({ rubric: 'Test rubric', usesEnvironmentState: true })
    const result = await evaluator.evaluateAsync({
      input: 'test',
      actualEnvironmentState: [{ name: 'db', state: { rows: 5 } }],
    })
    expect(result).toHaveLength(1)
    expect(result[0]!.testPass).toBe(true)
  })
})
