import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { TrajectoryEvaluator } from './trajectory-evaluator.js'

const sdkMocks = vi.hoisted(() => ({
  structuredOutput: { score: 0.9, testPass: true, reason: 'Mock trajectory evaluation' } as unknown,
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
  sdkMocks.structuredOutput = { score: 0.9, testPass: true, reason: 'Mock trajectory evaluation' }
  sdkMocks.configs.length = 0
  sdkMocks.invokeArgs.length = 0
  vi.clearAllMocks()
})

function evaluationData(): EvaluationData {
  return {
    input: "What's 2x2?",
    actualOutput: '2x2 is 4.',
    expectedOutput: '2x2 is 4.',
    actualTrajectory: ['calculator'],
    expectedTrajectory: ['calculator'],
    name: 'Simple math test',
  }
}

describe('TrajectoryEvaluator', () => {
  test('test_trajectory_evaluator_init_with_defaults', () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test trajectory rubric' })
    expect(evaluator.rubric).toBe('Test trajectory rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
  })

  test('test_trajectory_evaluator_init_with_custom_values', () => {
    const customPrompt = 'Custom trajectory prompt'
    const evaluator = new TrajectoryEvaluator({
      rubric: 'Custom rubric',
      trajectoryDescription: { tool1: 'description' },
      model: 'gpt-4',
      systemPrompt: customPrompt,
      includeInputs: false,
    })
    expect(evaluator.rubric).toBe('Custom rubric')
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe(customPrompt)
  })

  test('test_trajectory_evaluator_evaluate_with_full_data', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluate(evaluationData())

    // Verify Agent creation with the three scorer tools and system prompt
    expect(sdkMocks.configs).toHaveLength(1)
    const config = sdkMocks.configs[0] as { systemPrompt: string; tools?: unknown[] }
    expect(config.systemPrompt).toBe(evaluator.systemPrompt)
    expect(config.tools).toHaveLength(3)

    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).toContain("<Input>What's 2x2?</Input>")
    expect(prompt).toContain('<Output>2x2 is 4.')
    expect(prompt).toContain('<ExpectedOutput>2x2 is 4.</ExpectedOutput>')
    expect(prompt).toContain('<Trajectory>["calculator"]</Trajectory>')
    expect(prompt).toContain('<ExpectedTrajectory>["calculator"]</ExpectedTrajectory>')
    expect(prompt).toContain('<Rubric>Test rubric</Rubric>')
    expect(result[0]!.score).toBe(0.9)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_trajectory_evaluator_evaluate_without_inputs', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const result = await evaluator.evaluate(evaluationData())

    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<Input>')
    expect(prompt).toContain('<Output>2x2 is 4.')
    expect(prompt).toContain('<ExpectedOutput>2x2 is 4.</ExpectedOutput>')
    expect(prompt).toContain('<Trajectory>["calculator"]</Trajectory>')
    expect(prompt).toContain('<ExpectedTrajectory>["calculator"]</ExpectedTrajectory>')
    expect(prompt).toContain('<Rubric>Test rubric</Rubric>')
    expect(result[0]!.score).toBe(0.9)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_trajectory_evaluator_evaluate_without_expected_output', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({
      input: 'test',
      actualOutput: 'result',
      actualTrajectory: ['step1', 'step2'],
      expectedTrajectory: ['step1', 'step2'],
    })
    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<ExpectedOutput>')
    expect(prompt).toContain('<Output>result</Output>')
    expect(prompt).toContain('<Trajectory>["step1","step2"]</Trajectory>')
    expect(prompt).toContain('<ExpectedTrajectory>["step1","step2"]</ExpectedTrajectory>')
  })

  test('test_trajectory_evaluator_evaluate_without_expected_trajectory', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({
      input: 'test',
      actualOutput: 'result',
      expectedOutput: 'result',
      actualTrajectory: ['step1', 'step2'],
    })
    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<ExpectedTrajectory>')
    expect(prompt).toContain('<Trajectory>["step1","step2"]</Trajectory>')
  })

  test('test_trajectory_evaluator_evaluate_missing_actual_output', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({ input: 'test', actualTrajectory: ['step1'] })
    const prompt = sdkMocks.invokeArgs[0]!.prompt as string
    expect(prompt).not.toContain('<Output>')
  })

  test('test_trajectory_evaluator_evaluate_missing_actual_trajectory', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluate({ input: 'test', actualOutput: 'result' })).rejects.toThrow(
      /Please make sure the task function return a dictionary with the key 'trajectory'/,
    )
  })

  test('test_trajectory_evaluator_evaluate_async_with_full_data', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(sdkMocks.configs).toHaveLength(1)
    const config = sdkMocks.configs[0] as { tools?: unknown[] }
    expect(config.tools).toHaveLength(3)
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Mock trajectory evaluation')
  })

  test('test_trajectory_evaluator_evaluate_async_without_inputs', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(sdkMocks.configs).toHaveLength(1)
    const config = sdkMocks.configs[0] as { tools?: unknown[] }
    expect(config.tools).toHaveLength(3)
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
    expect(result[0]!.testPass).toBe(true)
    expect(result[0]!.reason).toBe('Mock trajectory evaluation')
  })

  test('test_trajectory_evaluator_evaluate_async_missing_actual_trajectory', async () => {
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluateAsync({ input: 'test', actualOutput: 'result' })).rejects.toThrow(
      /Please make sure the task function return a dictionary with the key 'trajectory'/,
    )
  })

  test('test_trajectory_evaluator_update_trajectory_description', () => {
    const initialDescription = { tool1: 'Initial description' }
    const evaluator = new TrajectoryEvaluator({ rubric: 'Test rubric', trajectoryDescription: initialDescription })
    expect(evaluator.trajectoryDescription).toEqual(initialDescription)

    const newDescription = { tool1: 'Updated description', tool2: 'New tool' }
    evaluator.updateTrajectoryDescription(newDescription)
    expect(evaluator.trajectoryDescription).toEqual(newDescription)
  })
})
