import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { InteractionsEvaluator } from './interactions-evaluator.js'

const sdkMocks = vi.hoisted(() => ({
  structuredOutput: { score: 0.85, testPass: true, reason: 'Mock interaction evaluation' } as unknown,
  configs: [] as unknown[],
  prompts: [] as unknown[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(config: unknown) {
        sdkMocks.configs.push(config)
      }
      async invoke(prompt: unknown): Promise<{ structuredOutput: unknown }> {
        sdkMocks.prompts.push(prompt)
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = { score: 0.85, testPass: true, reason: 'Mock interaction evaluation' }
  sdkMocks.configs.length = 0
  sdkMocks.prompts.length = 0
  vi.clearAllMocks()
})

function evaluationData(): EvaluationData {
  return {
    input: 'Analyze climate change impact',
    actualOutput: 'Climate change affects agriculture through drought, temperature, and pests.',
    expectedOutput: 'Climate change impacts agriculture via multiple factors.',
    actualTrajectory: ['planner', 'researcher'],
    actualInteractions: [
      { nodeName: 'planner', dependencies: [], messages: ['Breaking down the analysis task'] },
      { nodeName: 'researcher', dependencies: ['planner'], messages: ['Found key climate impacts'] },
    ],
    expectedInteractions: [
      { nodeName: 'planner', dependencies: [], messages: ['Plan the analysis approach'] },
      { nodeName: 'researcher', dependencies: ['planner'], messages: ['Research climate data'] },
    ],
    name: 'climate_analysis_test',
  }
}

describe('InteractionsEvaluator', () => {
  test('test_interactions_evaluator__init__with_defaults', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test interaction rubric' })
    expect(evaluator.rubric).toBe('Test interaction rubric')
    expect(evaluator.interactionDescription).toBeNull()
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
  })

  test('test_interactions_evaluator__init__with_custom_values', () => {
    const customPrompt = 'Custom interaction prompt'
    const evaluator = new InteractionsEvaluator({
      rubric: 'Custom rubric',
      interactionDescription: { planner: 'Plan rubric' },
      model: 'gpt-4',
      systemPrompt: customPrompt,
      includeInputs: false,
    })
    expect(evaluator.rubric).toBe('Custom rubric')
    expect(evaluator.interactionDescription).toEqual({ planner: 'Plan rubric' })
    expect(evaluator.model).toBe('gpt-4')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe(customPrompt)
  })

  test('test_interactions_evaluator_get_node_rubric_string', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'General rubric' })
    expect(evaluator.getNodeRubric('any_node')).toBe('General rubric')
  })

  test('test_interactions_evaluator_get_node_rubric_dict', () => {
    const evaluator = new InteractionsEvaluator({ rubric: { planner: 'Plan rubric', researcher: 'Research rubric' } })
    expect(evaluator.getNodeRubric('planner')).toBe('Plan rubric')
    expect(evaluator.getNodeRubric('researcher')).toBe('Research rubric')
  })

  test('test_interactions_evaluator_get_node_rubric_dict_missing_key', () => {
    const evaluator = new InteractionsEvaluator({ rubric: { planner: 'Plan rubric' } })
    expect(() => evaluator.getNodeRubric('missing_node')).toThrow(
      /Please make sure the rubric dictionary contains the key 'missing_node'/,
    )
  })

  test('test_interactions_evaluator_evaluate_with_full_data', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluate(evaluationData())
    expect(sdkMocks.configs).toHaveLength(1)
    const config = sdkMocks.configs[0] as { model?: unknown; systemPrompt: string }
    expect(config.model).toBeUndefined()
    expect(config.systemPrompt).toBe(evaluator.systemPrompt)
    // Verify invoke was called twice (once per interaction)
    expect(sdkMocks.prompts).toHaveLength(2)
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_interactions_evaluator_evaluate_without_inputs', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const result = await evaluator.evaluate(evaluationData())
    expect(sdkMocks.prompts).toHaveLength(2)
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
    const prompt = sdkMocks.prompts[0] as string
    expect(prompt).not.toContain('<Input>')
    expect(prompt).not.toContain('<Trajectory>')
  })

  test('test_interactions_evaluator_evaluate_missing_interactions', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluate({ input: 'test', actualOutput: 'result' })).rejects.toThrow(
      /Please make sure the task function returns a dictionary with the key 'interactions'/,
    )
  })

  test('test_interactions_evaluator_evaluate_missing_interaction_fields', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluate({ input: 'test', actualInteractions: [{}] })).rejects.toThrow()
  })

  test('test_interactions_evaluator_evaluate_missing_interaction_fields_no_error', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    // no error
    await expect(
      evaluator.evaluate({ input: 'test', actualInteractions: [{ nodeName: 'test' }] }),
    ).resolves.toBeDefined()
  })

  test('test_interactions_evaluator_evaluate_with_dict_rubric', async () => {
    const rubricDict = {
      planner: 'Evaluate planning quality and task breakdown',
      researcher: 'Assess research thoroughness and accuracy',
    }
    const evaluator = new InteractionsEvaluator({ rubric: rubricDict })
    const data: EvaluationData = {
      input: 'Analyze climate change',
      actualInteractions: [
        { nodeName: 'planner', dependencies: [], messages: ['Breaking down analysis'] },
        { nodeName: 'researcher', dependencies: ['planner'], messages: ['Research findings'] },
      ],
    }
    const result = await evaluator.evaluate(data)
    expect(sdkMocks.prompts).toHaveLength(2)
    const firstPrompt = sdkMocks.prompts[0] as string
    const secondPrompt = sdkMocks.prompts[1] as string
    expect(firstPrompt).toContain('Evaluate planning quality and task breakdown')
    expect(secondPrompt).toContain('Assess research thoroughness and accuracy')
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_interactions_evaluator_evaluate_dict_rubric_missing_node', async () => {
    const evaluator = new InteractionsEvaluator({ rubric: { planner: 'Plan rubric' } })
    const data: EvaluationData = {
      input: 'test',
      actualInteractions: [{ nodeName: 'missing_node', dependencies: [], messages: ['test message'] }],
    }
    await expect(evaluator.evaluate(data)).rejects.toThrow(
      /Please make sure the rubric dictionary contains the key 'missing_node'/,
    )
  })

  test('test_interactions_evaluator_evaluate_async_with_dict_rubric', async () => {
    const rubricDict = { planner: 'Evaluate planning approach', researcher: 'Assess research quality' }
    const evaluator = new InteractionsEvaluator({ rubric: rubricDict })
    const data: EvaluationData = {
      input: 'Climate analysis',
      actualInteractions: [
        { nodeName: 'planner', dependencies: [], messages: ['Plan analysis'] },
        { nodeName: 'researcher', dependencies: ['planner'], messages: ['Research data'] },
      ],
    }
    const result = await evaluator.evaluateAsync(data)
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_interactions_evaluator_compose_prompt_first_interaction', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const data: EvaluationData = {
      input: 'Test input',
      actualOutput: 'Test output',
      expectedOutput: 'Expected output',
      actualInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['First message'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['Second message'] },
      ],
      expectedInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['Expected first'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['Expected second'] },
      ],
    }
    const prompt = evaluator.composePrompt(data, 0, false)
    expect(prompt).toContain('Node Name: agent1')
    expect(prompt).toContain('First message')
    expect(prompt).toContain('<Input>Test input</Input>')
    expect(prompt).not.toContain('<Output>') // Only in last interaction
    expect(prompt).toContain('<ExpectedSequence>')
    expect(prompt).toContain('Test rubric')
  })

  test('test_interactions_evaluator_compose_prompt_last_interaction', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const data: EvaluationData = {
      input: 'Test input',
      actualOutput: 'Test output',
      expectedOutput: 'Expected output',
      actualInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['First message'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['Second message'] },
      ],
    }
    const prompt = evaluator.composePrompt(data, 1, true)
    expect(prompt).toContain('Evaluate this final interaction')
    expect(prompt).toContain('THE FINAL SCORE MUST BE A DECIMAL')
    expect(prompt).toContain('Node Name: agent2')
    expect(prompt).toContain('Second message')
    expect(prompt).toContain('<Output>Test output</Output>')
    expect(prompt).toContain('<ExpectedOutput>Expected output</ExpectedOutput>')
    expect(prompt).not.toContain('<Input>') // Only in first interaction
  })

  test('test_interactions_evaluator_compose_prompt_without_inputs', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric', includeInputs: false })
    const data: EvaluationData = {
      input: 'Test input',
      actualInteractions: [{ nodeName: 'agent1', dependencies: [], messages: ['First message'] }],
    }
    const prompt = evaluator.composePrompt(data, 0, true)
    expect(prompt).not.toContain('<Input>')
    expect(prompt).toContain('Node Name: agent1')
  })

  test('test_interactions_evaluator_compose_prompt_with_interaction_description', () => {
    const evaluator = new InteractionsEvaluator({
      rubric: 'Test rubric',
      interactionDescription: { agent1: 'First agent description' },
    })
    const data: EvaluationData = {
      input: 'Test input',
      actualInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['First message'] },
        { nodeName: 'agent2', dependencies: [], messages: ['Second message'] },
      ],
      actualOutput: 'output',
      expectedOutput: 'expected output',
    }
    const prompt = evaluator.composePrompt(data, 0, false)
    expect(prompt).toContain('<Input>')
    expect(prompt).toContain('<InteractionDescription>')
    expect(prompt).toContain('First agent description')
    expect(prompt).not.toContain('<Output>')
    expect(prompt).not.toContain('<ExpectedOutput>')
  })

  test('test_interactions_evaluator_compose_prompt_missing_interaction_fields', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const data: EvaluationData = { input: 'Test input', actualInteractions: [{}] }
    expect(() => evaluator.composePrompt(data, 0, true)).toThrow(
      /Please make sure the task function returns a dictionary/,
    )
  })

  test('test_interactions_evaluator_compose_prompt_with_list_input', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const data: EvaluationData = {
      input: ['First prompt', 'Second prompt'],
      actualInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['First response'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['Second response'] },
      ],
    }
    const prompt0 = evaluator.composePrompt(data, 0, false)
    expect(prompt0).toContain('<Input>First prompt</Input>')
    expect(prompt0).toContain('First response')

    const prompt1 = evaluator.composePrompt(data, 1, true)
    expect(prompt1).toContain('<Input>Second prompt</Input>')
    expect(prompt1).toContain('Second response')
  })

  test('test_interactions_evaluator_compose_prompt_with_mismatched_list_input', () => {
    const evaluator = new InteractionsEvaluator({ rubric: 'Test rubric' })
    const data: EvaluationData = {
      input: ['Only one prompt'],
      actualInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['First response'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['Second response'] },
      ],
    }
    const prompt0 = evaluator.composePrompt(data, 0, false)
    expect(prompt0).toContain('<Input>["Only one prompt"]</Input>')
    expect(prompt0).toContain('First response')

    const prompt1 = evaluator.composePrompt(data, 1, true)
    expect(prompt1).not.toContain('<Input>')
    expect(prompt1).toContain('Second response')
  })
})
