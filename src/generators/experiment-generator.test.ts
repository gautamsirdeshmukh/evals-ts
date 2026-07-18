import type { Agent } from '@strands-agents/sdk'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Case } from '../case.js'
import { Evaluator, InteractionsEvaluator, OutputEvaluator, TrajectoryEvaluator } from '../evaluators/index.js'
import { Experiment } from '../experiment.js'
import { ExperimentGenerator } from './experiment-generator.js'

/** Stub Agent whose invoke() resolves the given value (mirrors Python's mocked Agent). */
function fakeAgent(invoke: (prompt: unknown, options?: Record<string, unknown>) => Promise<unknown>): Agent {
  return { invoke } as unknown as Agent
}

/** A structured-output payload that satisfies the default (str, str) case schema. */
function caseOutput(name = 'test', input = 'hello', expectedOutput = 'answer'): Record<string, unknown> {
  return { name, input, expectedOutput }
}

describe('ExperimentGenerator', () => {
  it('test_experiment_generator__init__', () => {
    // Test initialization with no defaults
    const inputSchema = z.string()
    const outputSchema = z.number()
    const generator = new ExperimentGenerator({
      inputSchema,
      outputSchema,
      includeExpectedOutput: false,
      includeExpectedTrajectory: true,
      includeExpectedInteractions: true,
      includeMetadata: true,
      model: 'test-model',
      maxParallelCases: 5,
      rubricSystemPrompt: 'rubric system prompt',
      caseSystemPrompt: 'case system prompt',
    })
    expect(generator.inputSchema).toBe(inputSchema)
    expect(generator.outputSchema).toBe(outputSchema)
    expect(generator.includeExpectedOutput).toBe(false)
    expect(generator.includeExpectedTrajectory).toBe(true)
    expect(generator.includeExpectedInteractions).toBe(true)
    expect(generator.includeMetadata).toBe(true)
    expect(generator.model).toBe('test-model')
    expect(generator.maxParallelCases).toBe(5)
    expect(generator.rubricSystemPrompt).toBe('rubric system prompt')
    expect(generator.caseSystemPrompt).toBe('case system prompt')
  })

  it('test_experiment_generator__init__minimum', () => {
    // Test initialization with all defaults
    const inputSchema = z.string()
    const outputSchema = z.number()
    const generator = new ExperimentGenerator({ inputSchema, outputSchema })
    expect(generator.inputSchema).toBe(inputSchema)
    expect(generator.outputSchema).toBe(outputSchema)
  })

  it('test_experiment_generator_case_worker', async () => {
    // Test case worker functionality: one queued item produces one Case.
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({ structuredOutput: caseOutput() })),
    })

    const results = await generator.generateCases('test prompt', { numCases: 1 })

    expect(results).toHaveLength(1)
    expect(results[0]).toBeInstanceOf(Case)
  })

  it('test_experiment_generator_generate_cases_async', async () => {
    // Test async case generation
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      maxParallelCases: 2,
      agentFactory: () => fakeAgent(async () => ({ structuredOutput: caseOutput() })),
    })

    const cases = await generator.generateCases('test prompt', { numCases: 3 })

    expect(cases).toHaveLength(3)
    expect(cases.every((c) => c instanceof Case)).toBe(true)
  })

  it('test_experiment_generator_construct_evaluator_async_output', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({ toString: () => 'Generated rubric' })),
    })

    const evaluator = await generator.constructEvaluator('test prompt', OutputEvaluator)

    expect(evaluator).toBeInstanceOf(OutputEvaluator)
    expect((evaluator as OutputEvaluator).rubric).toBe('Generated rubric')
  })

  it('test_experiment_generator_construct_evaluator_async_trajectory', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({ toString: () => 'Generated rubric' })),
    })

    const evaluator = await generator.constructEvaluator('test prompt', TrajectoryEvaluator)

    expect(evaluator).toBeInstanceOf(TrajectoryEvaluator)
    expect((evaluator as TrajectoryEvaluator).rubric).toBe('Generated rubric')
  })

  it('test_experiment_generator_construct_evaluator_async_interactions', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({ toString: () => 'Generated rubric' })),
    })

    const evaluator = await generator.constructEvaluator('test prompt', InteractionsEvaluator)

    expect(evaluator).toBeInstanceOf(InteractionsEvaluator)
    expect((evaluator as InteractionsEvaluator).rubric).toBe('Generated rubric')
  })

  it('test_experiment_generator_construct_evaluator_async_invalid', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    class CustomEvaluator extends Evaluator {}

    await expect(generator.constructEvaluator('test prompt', CustomEvaluator)).rejects.toThrow(
      /is not a default evaluator/,
    )
  })

  it('test_experiment_generator_from_scratch_async_no_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const mockCases = [new Case({ name: 'test', input: 'hello' })]
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockCases)

    const experiment = await generator.fromScratch(['topic1'], 'test task', { numCases: 1 })

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(Evaluator)
  })

  it('test_experiment_generator_from_scratch_async_with_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const mockCases = [new Case({ name: 'test', input: 'hello' })]
    const mockEvaluator = new OutputEvaluator({ rubric: 'test rubric' })
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockCases)
    vi.spyOn(generator, 'constructEvaluator').mockResolvedValue(mockEvaluator)

    const experiment = await generator.fromScratch(['topic1'], 'test task', { evaluator: OutputEvaluator })

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(mockEvaluator)
  })

  it('test_experiment_generator_from_context_async_no_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const mockCases = [new Case({ name: 'test', input: 'hello' })]
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockCases)

    const experiment = await generator.fromContext('test context', 'test task', { numCases: 1 })

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(Evaluator)
  })

  it('test_experiment_generator_from_context_async_with_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const mockCases = [new Case({ name: 'test', input: 'hello' })]
    const mockEvaluator = new OutputEvaluator({ rubric: 'test rubric' })
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockCases)
    vi.spyOn(generator, 'constructEvaluator').mockResolvedValue(mockEvaluator)

    const experiment = await generator.fromContext('test context', 'test task', { evaluator: OutputEvaluator })

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(mockEvaluator)
  })

  it('test_experiment_generator_from_experiment_async_generic_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [new Evaluator()] })
    const mockNewCases = [new Case({ name: 'new', input: 'new_input' })]
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockNewCases)

    const experiment = await generator.fromExperiment(sourceExperiment, 'test task')

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockNewCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(Evaluator)
  })

  it('test_experiment_generator_from_experiment_async_default_evaluator', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceEvaluator = new OutputEvaluator({ rubric: 'source rubric' })
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [sourceEvaluator] })
    const mockNewCases = [new Case({ name: 'new', input: 'new_input' })]
    const mockNewEvaluator = new OutputEvaluator({ rubric: 'new rubric' })
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockNewCases)
    vi.spyOn(generator, 'constructEvaluator').mockResolvedValue(mockNewEvaluator)

    const experiment = await generator.fromExperiment(sourceExperiment, 'test task')

    expect(experiment).toBeInstanceOf(Experiment)
    expect(experiment.cases).toEqual(mockNewCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(mockNewEvaluator)
  })

  it('test_experiment_generator_update_current_experiment_async_add_cases_only', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceEvaluator = new Evaluator()
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [sourceEvaluator] })
    const mockNewCases = [new Case({ name: 'new', input: 'new_input' })]
    vi.spyOn(generator, 'generateCases').mockResolvedValue(mockNewCases)

    const experiment = await generator.updateCurrentExperiment(sourceExperiment, 'test task', {
      addNewCases: true,
      addNewRubric: false,
    })

    expect(experiment.cases).toHaveLength(2)
    expect(experiment.cases).toEqual([...sourceCases, ...mockNewCases])
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(sourceEvaluator)
  })

  it('test_experiment_generator_update_current_experiment_async_add_rubric_only', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceEvaluator = new OutputEvaluator({ rubric: 'source rubric' })
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [sourceEvaluator] })
    const mockNewEvaluator = new OutputEvaluator({ rubric: 'new rubric' })
    vi.spyOn(generator, 'constructEvaluator').mockResolvedValue(mockNewEvaluator)

    const experiment = await generator.updateCurrentExperiment(sourceExperiment, 'test task', {
      addNewCases: false,
      addNewRubric: true,
    })

    expect(experiment.cases).toEqual(sourceCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(mockNewEvaluator)
  })

  it('test_experiment_generator_update_current_experiment_async_new_evaluator_type', async () => {
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceEvaluator = new OutputEvaluator({ rubric: 'source rubric' })
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [sourceEvaluator] })
    const mockNewEvaluator = new TrajectoryEvaluator({ rubric: 'new rubric' })
    vi.spyOn(generator, 'constructEvaluator').mockResolvedValue(mockNewEvaluator)

    const experiment = await generator.updateCurrentExperiment(sourceExperiment, 'test task', {
      addNewCases: false,
      addNewRubric: true,
      newEvaluatorType: TrajectoryEvaluator,
    })

    expect(experiment.cases).toEqual(sourceCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(TrajectoryEvaluator)
  })

  it('test_experiment_generator_update_current_experiment_async_unsupported_evaluator_type', async () => {
    // Test updating experiment with unsupported evaluator type falls back to original
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const sourceCases = [new Case({ name: 'source', input: 'source_input' })]
    const sourceEvaluator = new OutputEvaluator({ rubric: 'source rubric' })
    const sourceExperiment = new Experiment({ cases: sourceCases, evaluators: [sourceEvaluator] })

    class UnsupportedEvaluator extends Evaluator {}

    const experiment = await generator.updateCurrentExperiment(sourceExperiment, 'test task', {
      addNewCases: false,
      addNewRubric: true,
      newEvaluatorType: UnsupportedEvaluator,
    })

    expect(experiment.cases).toEqual(sourceCases)
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBe(sourceEvaluator)
  })

  it('test_experiment_generator_default_evaluators_mapping', () => {
    const generator = new ExperimentGenerator({ inputSchema: z.string(), outputSchema: z.string() })

    expect(generator.defaultEvaluators.has(OutputEvaluator)).toBe(true)
    expect(generator.defaultEvaluators.has(TrajectoryEvaluator)).toBe(true)
    expect(generator.defaultEvaluators.has(InteractionsEvaluator)).toBe(true)
  })

  it('test_experiment_generator_generate_cases_async_with_topics', async () => {
    // Test async case generation with topic planning
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({ structuredOutput: caseOutput() })),
    })

    vi.spyOn(
      generator as unknown as { preparePrompts: (...args: unknown[]) => Promise<[string, number][]> },
      'preparePrompts',
    ).mockResolvedValue([
      ['prompt1', 2],
      ['prompt2', 1],
    ])

    const cases = await generator.generateCases('test prompt', { numCases: 3, numTopics: 2 })

    expect(cases).toHaveLength(3)
  })

  it('test_experiment_generator_prepare_generation_prompts_with_topics', async () => {
    // Test prompt preparation with topic planning. The TopicPlanner is driven
    // through the injected agentFactory (the DI seam replacing Python's @patch).
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () =>
        fakeAgent(async () => ({
          structuredOutput: {
            topics: [
              { title: 'T1', description: 'D1', keyAspects: ['a1'] },
              { title: 'T2', description: 'D2', keyAspects: ['a2'] },
            ],
          },
        })),
    })

    const result = await (
      generator as unknown as { preparePrompts: (p: string, n: number, t?: number) => Promise<[string, number][]> }
    ).preparePrompts('base prompt', 10, 2)

    expect(result).toHaveLength(2)
    expect(result.every(([prompt, count]) => typeof prompt === 'string' && Number.isInteger(count))).toBe(true)
  })

  it('test_experiment_generator_from_context_async_with_num_topics', async () => {
    // Test generating experiment from context with numTopics parameter
    const generator = new ExperimentGenerator({
      inputSchema: z.string(),
      outputSchema: z.string(),
      agentFactory: () => fakeAgent(async () => ({})),
    })

    const mockCases = [new Case({ name: 'test', input: 'hello' })]
    const generateSpy = vi.spyOn(generator, 'generateCases').mockResolvedValue(mockCases)

    const experiment = await generator.fromContext('test context', 'test task', { numCases: 1, numTopics: 3 })

    expect(generateSpy).toHaveBeenCalledOnce()
    expect(generateSpy.mock.calls[0]?.[1]?.numTopics).toBe(3)
    expect(experiment).toBeInstanceOf(Experiment)
  })
})
