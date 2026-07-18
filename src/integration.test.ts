import { isDeepStrictEqual } from 'node:util'
import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Case } from './case.js'
import { Experiment } from './experiment.js'
import { Evaluator, InteractionsEvaluator, OutputEvaluator, TrajectoryEvaluator } from './evaluators/index.js'
import { extractAgentToolsUsedFromMessages } from './extractors/tools-use-extractor.js'
import type { EvaluationData, EvaluationOutput, TaskOutput } from './types/evaluation.js'

const mockScore = 0.8

// Mock agent for evaluators: every `invoke` returns the same structured EvaluationOutput. Python
// patches the module-level `Agent` and stubs `invoke_async`; the TypeScript evaluators call
// `new Agent(config).invoke(...)`, so we count invocations via `sdkMocks.invokeCount`.
const sdkMocks = vi.hoisted(() => ({
  invokeCount: 0,
  structuredOutput: { score: 0.8, testPass: true, reason: 'LLM evaluation' } as unknown,
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      async invoke(): Promise<{ structuredOutput: unknown }> {
        sdkMocks.invokeCount += 1
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

beforeEach(() => {
  sdkMocks.invokeCount = 0
  sdkMocks.structuredOutput = { score: mockScore, testPass: true, reason: 'LLM evaluation' }
})

afterEach(() => {
  vi.clearAllMocks()
})

/** Simple evaluator for integration testing */
class SimpleEvaluator extends Evaluator<string, string> {
  override evaluate(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    // Python compares actual/expected with `==`, which is value equality (including for lists);
    // use deep equality so list inputs behave the same way here.
    const score = isDeepStrictEqual(evaluationCase.actualOutput, evaluationCase.expectedOutput) ? 1.0 : 0.0
    return [{ score, testPass: score > 0.5, reason: 'Integration test' }]
  }
}

function cases(): Case<string, string>[] {
  return [
    new Case({ name: 'exact_match', input: 'hello', expectedOutput: 'hello' }),
    new Case({ name: 'no_match', input: 'foo', expectedOutput: 'bar' }),
    new Case({ name: 'partial', input: 'test', expectedOutput: 'test_result' }),
  ]
}

function interactionCase(): Case<string, string>[] {
  return [
    new Case({
      name: 'interaction_test',
      input: 'hello',
      expectedOutput: 'world',
      expectedInteractions: [
        { nodeName: 'agent1', dependencies: [], messages: ['processing hello'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['final result'] },
      ],
    }),
  ]
}

describe('integration', () => {
  test('test_integration_dataset_with_simple_evaluator', async () => {
    // Test complete workflow: Dataset + Cases + SimpleEvaluator + EvaluationReport
    const experiment = new Experiment<string, string>({ cases: cases(), evaluators: [new SimpleEvaluator()] })

    const echoTask = (evaluationCase: Case<string, string>): string => evaluationCase.input

    const report = await experiment.runEvaluations(echoTask)

    // Verify complete workflow
    expect(report.scores).toHaveLength(3)
    expect(report.scores[0]).toBe(1.0) // exact match
    expect(report.scores[1]).toBe(0.0) // no match
    expect(report.scores[2]).toBe(0.0) // partial no match
    expect(report.overallScore).toBe(1.0 / 3)
    expect(report.testPasses).toEqual([true, false, false])
    expect(report.cases).toHaveLength(3)
  })

  test('test_integration_dataset_with_dict_output_task', async () => {
    // Test Experiment with task returning dictionary output
    const experiment = new Experiment({ cases: cases(), evaluators: [new SimpleEvaluator()] })

    const dictTask = (evaluationCase: Case<string, string>): TaskOutput<string, string> => ({
      output: evaluationCase.input,
      trajectory: ['step1', 'step2'],
      interactions: [{ nodeName: 'agent1', dependencies: [], messages: ['processing hello'] }],
    })

    const report = await experiment.runEvaluations(dictTask)

    expect(report.scores).toHaveLength(3)
    expect(report.scores[0]).toBe(1.0) // exact match
    expect(report.scores[1]).toBe(0.0) // no match
    expect(report.scores[2]).toBe(0.0) // partial no match
    expect(report.overallScore).toBe(1.0 / 3)
    expect(report.testPasses).toEqual([true, false, false])
    expect(report.cases).toHaveLength(3)
  })

  test('test_integration_dataset_with_output_evaluator', async () => {
    // Test Experiment with OutputEvaluator integration
    const outputEvaluator = new OutputEvaluator({ rubric: 'Test if outputs match exactly' })
    const experiment = new Experiment<string, string>({ cases: cases(), evaluators: [outputEvaluator] })

    const simpleTask = (evaluationCase: Case<string, string>): string => `processed_${evaluationCase.input}`

    const report = await experiment.runEvaluations(simpleTask)

    // Verify LLM evaluator was called for each test case
    expect(sdkMocks.invokeCount).toBe(3)
    expect(report.scores).toHaveLength(3)
    expect(report.scores.every((score) => Math.abs(score - mockScore) <= 0.00001)).toBe(true)
    expect(Math.abs(report.overallScore - mockScore)).toBeLessThanOrEqual(0.00001)
  })

  test('test_integration_evaluation_report_display', async () => {
    // Test that EvaluationReport display works with real data
    const experiment = new Experiment({ cases: cases(), evaluators: [new SimpleEvaluator()] })

    const mixedTask = (evaluationCase: Case<string, string>): string => {
      if (evaluationCase.input === 'hello') return 'hello'
      return 'different'
    }

    const report = await experiment.runEvaluations(mixedTask)

    // Test that display method doesn't crash
    let displaySuccess: boolean
    try {
      report.display()
      displaySuccess = true
    } catch {
      displaySuccess = false
    }

    expect(displaySuccess).toBe(true)
    expect(report.cases).toHaveLength(3)
  })

  test('test_integration_dataset_with_trajectory_evaluator', async () => {
    // Test Experiment with TrajectoryEvaluator integration
    const trajectoryEvaluator = new TrajectoryEvaluator({ rubric: 'Test if trajectories match exactly' })
    const experiment = new Experiment<string, string>({ cases: cases(), evaluators: [trajectoryEvaluator] })

    const simpleTask = (evaluationCase: Case<string, string>): TaskOutput<string, string> => ({
      output: `processed_${evaluationCase.input}`,
      trajectory: ['step1', 'step2'],
    })

    const report = await experiment.runEvaluations(simpleTask)

    // Verify the evaluator was called for each test case
    expect(report.scores).toHaveLength(3)
    expect(report.scores.every((score) => Math.abs(score - mockScore) <= 0.00001)).toBe(true)
    expect(Math.abs(report.overallScore - mockScore)).toBeLessThanOrEqual(0.00001)
  })

  test('test_integration_dataset_with_list_inputs', async () => {
    // Test Experiment with list inputs
    const listCases = [
      new Case<string[], string[]>({ input: ['hello', 'world'], expectedOutput: ['hello', 'world'] }),
      new Case<string[], string[]>({ input: ['foo', 'bar'], expectedOutput: ['foo', 'bar'] }),
    ]
    const experiment = new Experiment<string[], string[]>({
      cases: listCases,
      evaluators: [new SimpleEvaluator() as unknown as Evaluator<string[], string[]>],
    })

    const listTask = (evaluationCase: Case<string[], string[]>): string[] => evaluationCase.input

    const report = await experiment.runEvaluations(listTask)

    // no error in display
    report.display()
    expect(report.scores).toHaveLength(2)
    expect(report.scores[0]).toBe(1.0) // exact match
    expect(report.scores[1]).toBe(1.0) // exact match
    expect(report.overallScore).toBe(1.0)
    expect(report.testPasses).toEqual([true, true])
    expect(report.cases).toHaveLength(2)
  })

  test('test_integration_async_dataset_with_simple_evaluator', async () => {
    // Test async workflow: Dataset + Cases + SimpleEvaluator
    const experiment = new Experiment({ cases: cases(), evaluators: [new SimpleEvaluator()] })

    const echoTask = (evaluationCase: Case<string, string>): string => evaluationCase.input

    const report = await experiment.runEvaluationsAsync(echoTask)

    // Verify complete workflow
    expect(report.scores).toHaveLength(3)
    expect([...report.scores].sort((a, b) => b - a)).toEqual([1.0, 0.0, 0.0])
    expect(report.overallScore).toBe(1.0 / 3)
    expect(report.testPasses.filter(Boolean).length).toBe(1)
    expect(report.cases).toHaveLength(3)
  })

  test('test_integration_async_dataset_with_async_task', async () => {
    // Test async workflow with async task function
    const experiment = new Experiment({ cases: cases(), evaluators: [new SimpleEvaluator()] })

    const asyncEchoTask = async (evaluationCase: Case<string, string>): Promise<string> => {
      await new Promise((resolve) => setTimeout(resolve, 10)) // Simulate async work
      return evaluationCase.input
    }

    const report = await experiment.runEvaluationsAsync(asyncEchoTask)

    // Verify complete workflow
    expect(report.scores).toHaveLength(3)
    expect(report.scores[0]).toBe(1.0) // exact match
    expect(report.scores[1]).toBe(0.0) // no match
    expect(report.scores[2]).toBe(0.0) // partial no match
    expect(report.overallScore).toBe(1.0 / 3)
    expect(report.testPasses).toEqual([true, false, false])
    expect(report.cases).toHaveLength(3)
  })

  test('test_integration_async_dataset_with_output_evaluator', async () => {
    // Test async Experiment with OutputEvaluator integration
    const outputEvaluator = new OutputEvaluator({ rubric: 'Test if outputs match exactly' })
    const experiment = new Experiment<string, string>({ cases: cases(), evaluators: [outputEvaluator] })

    const simpleTask = (evaluationCase: Case<string, string>): string => `processed_${evaluationCase.input}`

    const report = await experiment.runEvaluationsAsync(simpleTask)

    // Verify results
    expect(report.scores).toHaveLength(3)
    expect(report.scores.every((score) => Math.abs(score - mockScore) <= 0.00001)).toBe(true)
    expect(Math.abs(report.overallScore - mockScore)).toBeLessThanOrEqual(0.00001)
  })

  test('test_integration_async_dataset_concurrency', async () => {
    // Test that async evaluations run concurrently
    // Create a dataset with more test cases
    const manyCases = Array.from(
      { length: 10 },
      (_, i) => new Case({ name: `case${i}`, input: `input${i}`, expectedOutput: `input${i}` }),
    )
    const experiment = new Experiment({ cases: manyCases, evaluators: [new SimpleEvaluator()] })

    // Track how many tasks are in flight at once instead of timing the run:
    // wall-clock assertions flake on loaded CI runners.
    let inFlight = 0
    let peakInFlight = 0

    const trackingTask = async (evaluationCase: Case<string, string>): Promise<string> => {
      inFlight += 1
      peakInFlight = Math.max(peakInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 10))
      inFlight -= 1
      return evaluationCase.input
    }

    const report = await experiment.runEvaluationsAsync(trackingTask, { maxWorkers: 5 })

    // With 10 tasks and 5 workers, tasks must overlap (sequential execution
    // would never exceed 1) and must respect the worker limit.
    expect(peakInFlight).toBeGreaterThan(1)
    expect(peakInFlight).toBeLessThanOrEqual(5)

    // Verify results
    expect(report.scores).toHaveLength(10)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
    expect(report.overallScore).toBe(1.0)
  })

  test('test_experiment_with_interactions_evaluator', async () => {
    // Test Experiment with InteractionsEvaluator integration
    const interactionsEvaluator = new InteractionsEvaluator({ rubric: 'Test if interactions match expected sequence' })
    const experiment = new Experiment({ cases: interactionCase(), evaluators: [interactionsEvaluator] })

    const taskWithInteractions = (): TaskOutput<string, string> => ({
      output: 'world',
      interactions: [
        { nodeName: 'agent1', dependencies: [], messages: ['processing hello'] },
        { nodeName: 'agent2', dependencies: ['agent1'], messages: ['final result'] },
      ],
    })

    const report = await experiment.runEvaluations(taskWithInteractions)

    // Verify the evaluator was called (once per interaction, so 2 times)
    expect(sdkMocks.invokeCount).toBe(2)
    expect(report.scores).toHaveLength(1)
    expect(Math.abs(report.scores[0]! - mockScore)).toBeLessThanOrEqual(0.00001)
    expect(Math.abs(report.overallScore - mockScore)).toBeLessThanOrEqual(0.00001)
  })

  test('test_async_dataset_with_interactions', async () => {
    // Test async Experiment with interactions data
    const experiment = new Experiment({ cases: interactionCase(), evaluators: [new SimpleEvaluator()] })

    const asyncInteractionsTask = async (): Promise<TaskOutput<string, string>> => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return {
        output: 'world',
        interactions: [
          { nodeName: 'agent1', dependencies: [], messages: ['processing hello'] },
          { nodeName: 'agent2', dependencies: ['agent1'], messages: ['final result'] },
        ],
      }
    }

    const report = await experiment.runEvaluationsAsync(asyncInteractionsTask)

    expect(report.scores).toHaveLength(1)
    expect(report.cases).toHaveLength(1)
    expect(report.cases[0]!.actual_interactions).not.toBeNull()
    expect((report.cases[0]!.actual_interactions as unknown[]).length).toBe(2)
  })

  test('test_integration_tool_error_extraction', () => {
    // Test that is_error field is correctly extracted from tool execution
    // Create mock messages simulating tool success and error
    const messages = [
      { role: 'user', content: [{ text: 'test' }] },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'tool1', name: 'success_tool', input: {} } }],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: 'ok' }], toolUseId: 'tool1' } }],
      },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'tool2', name: 'error_tool', input: {} } }],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'error', content: [{ text: 'failed' }], toolUseId: 'tool2' } }],
      },
    ]

    const toolsUsed = extractAgentToolsUsedFromMessages(messages)

    expect(toolsUsed).toHaveLength(2)
    expect(toolsUsed[0]!.name).toBe('success_tool')
    expect(toolsUsed[0]!.is_error).toBe(false)
    expect(toolsUsed[1]!.name).toBe('error_tool')
    expect(toolsUsed[1]!.is_error).toBe(true)
  })
})
