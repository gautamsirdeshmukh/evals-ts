import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextWindowOverflowError, ModelThrottledError } from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Case } from './case.js'
import type { EvaluationDataStore } from './evaluation-data-store.js'
import {
  Contains,
  Equals,
  Evaluator,
  OutputEvaluator,
  StartsWith,
  ToolCalled,
  TrajectoryEvaluator,
} from './evaluators/index.js'
import * as builtinEvaluators from './evaluators/index.js'
import { DEFAULT_BEDROCK_MODEL_ID } from './evaluators/evaluator.js'
import { Experiment, isThrottlingError, throttlingRetryConfig, type EvalSpan, type EvalTracer } from './experiment.js'
import { EventLoopError } from './utils.js'
import { TraceProvider } from './providers/index.js'
import type { EvaluationData, EvaluationOutput, TaskOutput } from './types/evaluation.js'
import { AgentInvocationSpan, Session, SpanInfo, ToolConfig, Trace } from './types/trace.js'

type EvaluatorCtor = new (options?: any) => Evaluator

class MockEvaluator extends Evaluator<string, string> {
  override evaluate(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    // Simple mock: pass if actual equals expected
    const score = evaluationCase.actualOutput === evaluationCase.expectedOutput ? 1.0 : 0.0
    return [{ score, testPass: score > 0.5, reason: 'Mock evaluation' }]
  }
}

class MockEvaluator2 extends Evaluator<string, string> {
  // Second mock evaluator that always returns 0.5 for distinguishable results
  override evaluate(): EvaluationOutput[] {
    return [{ score: 0.5, testPass: true, reason: 'Mock evaluation 2' }]
  }
}

class ThrowingEvaluator extends Evaluator<string, string> {
  // Evaluator that always throws an exception - used to test error isolation
  override evaluate(): EvaluationOutput[] {
    throw new Error('Evaluator exploded')
  }
}

// A recording mock tracer, mirroring the way Python patches `experiment._tracer`.
interface RecordedSpan extends EvalSpan {
  setAttributesCalls: Record<string, unknown>[]
  recordExceptionCalls: Error[]
}

function makeRecordingTracer(traceId = 'mock_trace_id'): {
  tracer: EvalTracer
  startCalls: { name: string; attributes: Record<string, unknown> }[]
  spans: RecordedSpan[]
} {
  const startCalls: { name: string; attributes: Record<string, unknown> }[] = []
  const spans: RecordedSpan[] = []
  const tracer: EvalTracer = {
    async startAsCurrentSpan(name, attributes, run) {
      startCalls.push({ name, attributes })
      const span: RecordedSpan = {
        setAttributesCalls: [],
        recordExceptionCalls: [],
        setAttributes(attrs) {
          this.setAttributesCalls.push(attrs)
        },
        recordException(error) {
          this.recordExceptionCalls.push(error)
        },
        spanContext() {
          return { traceId }
        },
      }
      spans.push(span)
      return run(span)
    },
  }
  return { tracer, startCalls, spans }
}

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('Experiment', () => {
  test('test_experiment__init__full', () => {
    // Test creating an Experiment with test cases and evaluators
    const mockEvaluator = new MockEvaluator()
    const cases = [
      new Case({ name: 'test1', input: 'hello', expectedOutput: 'world' }),
      new Case({ name: 'test2', input: 'foo', expectedOutput: 'bar' }),
    ]

    const experiment = new Experiment({ cases, evaluators: [mockEvaluator] })

    expect(experiment.cases).toHaveLength(2)
    expect(experiment.evaluators).toEqual([mockEvaluator])

    const eval2 = new MockEvaluator2()
    const experiment2 = new Experiment({ cases, evaluators: [mockEvaluator, eval2] })
    expect(experiment2.evaluators).toHaveLength(2)
  })

  test('test_experiment__init__partial_cases', () => {
    // Test creating an Experiment with test cases only
    const cases = [
      new Case({ name: 'test1', input: 'hello', expectedOutput: 'world' }),
      new Case({ name: 'test2', input: 'foo', expectedOutput: 'bar' }),
    ]

    const experiment = new Experiment({ cases })

    expect(experiment.cases).toHaveLength(2)
    // Should have default evaluator list
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(Evaluator)
  })

  test('test_experiment__init__partial_evaluators', () => {
    // Test creating an Experiment with evaluators only
    const evaluator = new Evaluator()
    const experiment = new Experiment({ evaluators: [evaluator] })

    expect(experiment.cases).toHaveLength(0)
    expect(experiment.evaluators).toEqual([evaluator])
  })

  test('test_experiment_cases_getter_deep_copy', () => {
    // Test cases getter should return deep copies
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const retrieved = experiment.cases
    retrieved[0]!.name = 'modified'

    expect(experiment.cases[0]!.name).toBe('test')
  })

  test('test_experiment_cases_setter', () => {
    // Test cases setter updates experiment
    const case1 = new Case({ name: 'test1', input: 'hello', expectedOutput: 'world' })
    const case2 = new Case({ name: 'test2', input: 'hi', expectedOutput: 'there' })
    const experiment = new Experiment({ cases: [case1], evaluators: [new MockEvaluator()] })

    experiment.cases = [case2]
    expect(experiment.cases[0]!.name).toBe('test2')
  })

  test('test_experiment_evaluators_getter', () => {
    // Test evaluators getter returns evaluators
    const evaluator = new MockEvaluator()
    const experiment = new Experiment({ cases: [], evaluators: [evaluator] })

    expect(experiment.evaluators).toEqual([evaluator])
  })

  test('test_experiment_evaluators_setter', () => {
    // Test evaluators setter updates experiment
    const eval1 = new Evaluator()
    const eval2 = new MockEvaluator()
    const experiment = new Experiment({ cases: [], evaluators: [eval1] })

    experiment.evaluators = [eval2]
    expect(experiment.evaluators).toEqual([eval2])

    const eval3 = new MockEvaluator2()
    experiment.evaluators = [eval2, eval3]
    expect(experiment.evaluators).toEqual([eval2, eval3])
  })

  test('test_experiment__run_task_async_with_input_update', async () => {
    // Test runTaskAsync with dictionary output containing updated input
    const evaluationCase = new Case({ name: 'test', input: 'original_input', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const taskWithInputUpdate = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: `response to ${c.input}`,
      input: 'async_updated_input',
    })

    const result = await experiment.runTaskAsync(taskWithInputUpdate, evaluationCase)

    expect(result.input).toBe('async_updated_input')
    expect(result.actualOutput).toBe('response to original_input')
  })

  test('test_experiment_run_evaluations_async_function_raises_error', async () => {
    // Test runEvaluations raises when async task is passed
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const asyncTask = async (c: Case<string, string>): Promise<string> => `response to ${c.input}`

    await expect(experiment.runEvaluations(asyncTask)).rejects.toThrow(
      'Async task is not supported. Please use run_evaluations_async instead.',
    )
  })

  test('test_experiment__run_task_async_with_sync_task', async () => {
    // Test runTaskAsync with a synchronous task function
    const syncTask = (c: Case<string, string>): string => c.input
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const context = await experiment.runTaskAsync(syncTask, evaluationCase)
    expect(context.input).toBe('hello')
    expect(context.actualOutput).toBe('hello')
    expect(context.expectedOutput).toBe('world')
  })

  test('test_experiment__run_task_async_with_async_task', async () => {
    // Test runTaskAsync with an asynchronous task function
    const asyncTask = async (c: Case<string, string>): Promise<string> => c.input
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const context = await experiment.runTaskAsync(asyncTask, evaluationCase)
    expect(context.input).toBe('hello')
    expect(context.actualOutput).toBe('hello')
    expect(context.expectedOutput).toBe('world')
  })

  test('test_experiment_run_evaluations', async () => {
    // Test complete evaluation run
    const mockEvaluator = new MockEvaluator()
    const cases = [
      new Case({ name: 'match', input: 'hello', expectedOutput: 'hello' }),
      new Case({ name: 'no_match', input: 'foo', expectedOutput: 'bar' }),
    ]
    const experiment = new Experiment({ cases, evaluators: [mockEvaluator] })

    const echoTask = (c: Case<string, string>): string => c.input

    const report = await experiment.runEvaluations(echoTask)

    expect(new Set(report.cases.map((row) => row.evaluator))).toEqual(new Set(['MockEvaluator']))
    expect(report.scores).toHaveLength(2)
    expect(report.scores[0]).toBe(1.0) // match
    expect(report.scores[1]).toBe(0.0) // no match
    expect(report.testPasses[0]).toBe(true)
    expect(report.testPasses[1]).toBe(false)
    expect(report.overallScore).toBe(0.5)
    expect(report.cases).toHaveLength(2)

    const experiment2 = new Experiment({ cases, evaluators: [mockEvaluator, new MockEvaluator2()] })
    const report2 = await experiment2.runEvaluations(echoTask)
    expect(new Set(report2.cases.map((row) => row.evaluator))).toEqual(new Set(['MockEvaluator', 'MockEvaluator2']))
    expect(report2.scores).toHaveLength(4)

    const byEvaluator: Record<string, number[]> = { MockEvaluator: [], MockEvaluator2: [] }
    report2.cases.forEach((row, index) => byEvaluator[row.evaluator as string]!.push(report2.scores[index]!))
    expect(byEvaluator.MockEvaluator).toEqual([1.0, 0.0])
    expect(byEvaluator.MockEvaluator2).toEqual([0.5, 0.5])
  })

  test('test_experiment_run_evaluations_task_executed_once', async () => {
    // Test that task is executed only once per case even with multiple evaluators
    let taskCallCount = 0
    const countingTask = (c: Case<string, string>): string => {
      taskCallCount += 1
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({
      cases: [evaluationCase],
      evaluators: [new MockEvaluator(), new MockEvaluator2()],
    })

    await experiment.runEvaluations(countingTask)

    expect(taskCallCount).toBe(1)
  })
})

describe('Experiment to_dict', () => {
  function expectedCase(sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      name: 'test',
      session_id: sessionId,
      input: 'hello',
      expected_output: 'world',
      expected_assertion: null,
      expected_trajectory: null,
      expected_interactions: null,
      expected_environment_state: null,
      metadata: null,
      ...overrides,
    }
  }

  test('test_experiment_to_dict_empty', () => {
    const experiment = new Experiment({ cases: [], evaluators: [new MockEvaluator()] })
    expect(experiment.toDict()).toEqual({ cases: [], evaluators: [{ evaluator_type: 'MockEvaluator' }] })
  })

  test('test_experiment_to_dict_non_empty', () => {
    const mockEvaluator = new MockEvaluator()
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const experiment = new Experiment({ cases, evaluators: [mockEvaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [expectedCase(sessionId)],
      evaluators: [{ evaluator_type: 'MockEvaluator' }],
    })

    const eval2 = new OutputEvaluator({ rubric: 'test rubric' })
    const experiment2 = new Experiment({ cases, evaluators: [mockEvaluator, eval2] })
    const result = experiment2.toDict() as { evaluators: Record<string, unknown>[] }
    expect(result.evaluators).toHaveLength(2)
    expect(result.evaluators[0]).toEqual({ evaluator_type: 'MockEvaluator' })
    expect(result.evaluators[1]!.evaluator_type).toBe('OutputEvaluator')
  })

  test('test_experiment_to_dict_OutputEvaluator_full', () => {
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const evaluator = new OutputEvaluator({
      rubric: 'rubric',
      model: 'model',
      includeInputs: false,
      systemPrompt: 'system prompt',
    })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [expectedCase(sessionId)],
      evaluators: [
        {
          evaluator_type: 'OutputEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    })
  })

  test('test_experiment_to_dict_OutputEvaluator_default', () => {
    // The evaluator's data should not include default information.
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const evaluator = new OutputEvaluator({ rubric: 'rubric' })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [expectedCase(sessionId)],
      evaluators: [{ evaluator_type: 'OutputEvaluator', rubric: 'rubric', model_id: DEFAULT_BEDROCK_MODEL_ID }],
    })
  })

  test('test_experiment_to_dict_TrajectoryEvaluator_default', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const evaluator = new TrajectoryEvaluator({ rubric: 'rubric' })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [expectedCase(sessionId, { expected_trajectory: ['step1', 'step2'] })],
      evaluators: [{ evaluator_type: 'TrajectoryEvaluator', rubric: 'rubric', model_id: DEFAULT_BEDROCK_MODEL_ID }],
    })
  })

  test('test_experiment_to_dict_TrajectoryEvaluator_full', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const evaluator = new TrajectoryEvaluator({
      rubric: 'rubric',
      model: 'model',
      includeInputs: false,
      systemPrompt: 'system prompt',
    })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [expectedCase(sessionId, { expected_trajectory: ['step1', 'step2'] })],
      evaluators: [
        {
          evaluator_type: 'TrajectoryEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    })
  })

  test('test_experiment_to_dict_InteractionsEvaluator_default', () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedInteractions: interactions }),
    ]
    const evaluator = new builtinEvaluators.InteractionsEvaluator({ rubric: 'rubric' })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [
        expectedCase(sessionId, {
          expected_interactions: [{ node_name: 'agent1', dependencies: [], messages: ['hello'] }],
        }),
      ],
      evaluators: [{ evaluator_type: 'InteractionsEvaluator', rubric: 'rubric', model_id: DEFAULT_BEDROCK_MODEL_ID }],
    })
  })

  test('test_experiment_to_dict_InteractionsEvaluator_full', () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedInteractions: interactions }),
    ]
    const evaluator = new builtinEvaluators.InteractionsEvaluator({
      rubric: 'rubric',
      model: 'model',
      includeInputs: false,
      systemPrompt: 'system prompt',
    })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [
        expectedCase(sessionId, {
          expected_interactions: [{ node_name: 'agent1', dependencies: [], messages: ['hello'] }],
        }),
      ],
      evaluators: [
        {
          evaluator_type: 'InteractionsEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    })
  })

  test('test_experiment_to_dict_case_dict', () => {
    // Test converting experiment with Case with dictionaries as types.
    const evaluationCase = new Case({
      name: 'test',
      input: { field1: 'hello' },
      expectedOutput: { field2: 'world' },
      metadata: {},
    })
    const experiment = new Experiment<any, any>({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const sessionId = experiment.cases[0]!.sessionId
    expect(experiment.toDict()).toEqual({
      cases: [
        {
          name: 'test',
          session_id: sessionId,
          input: { field1: 'hello' },
          expected_output: { field2: 'world' },
          expected_assertion: null,
          expected_trajectory: null,
          expected_interactions: null,
          expected_environment_state: null,
          metadata: {},
        },
      ],
      evaluators: [{ evaluator_type: 'MockEvaluator' }],
    })
  })

  test('test_experiment_to_dict_case_function', () => {
    // Test converting experiment with Case with function as types.
    const simpleEcho = (query: string): string => query
    const evaluationCase = new Case({ name: 'test', input: simpleEcho })
    const experiment = new Experiment<any, any>({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const sessionId = experiment.cases[0]!.sessionId
    const result = experiment.toDict() as { cases: Record<string, unknown>[] }
    expect(result.cases[0]!.input).toBe(simpleEcho)
    expect(result.cases[0]!.session_id).toBe(sessionId)
    expect(result.cases[0]!.expected_output).toBeNull()
  })
})

describe('Experiment from_dict', () => {
  test('test_experiment_from_dict_custom', () => {
    const dictExperiment = { cases: [], evaluators: [{ evaluator_type: 'MockEvaluator' }] }
    const experiment = Experiment.fromDict(dictExperiment, [MockEvaluator])
    expect(experiment.cases).toEqual([])
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(MockEvaluator)

    const dictExperiment2 = {
      cases: [],
      evaluators: [{ evaluator_type: 'MockEvaluator' }, { evaluator_type: 'OutputEvaluator', rubric: 'test' }],
    }
    const experiment2 = Experiment.fromDict(dictExperiment2, [MockEvaluator])
    expect(experiment2.evaluators).toHaveLength(2)
    expect(experiment2.evaluators[0]).toBeInstanceOf(MockEvaluator)
    expect(experiment2.evaluators[1]).toBeInstanceOf(OutputEvaluator)
  })

  test('test_experiment_from_dict_OutputEvaluator', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const dictExperiment = {
      cases,
      evaluators: [
        {
          evaluator_type: 'OutputEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    }
    const experiment = Experiment.fromDict(dictExperiment, [OutputEvaluator])
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as OutputEvaluator
    expect(evaluator).toBeInstanceOf(OutputEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBe('model')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe('system prompt')
  })

  test('test_experiment_from_dict_OutputEvaluator_defaults', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const dictExperiment = { cases, evaluators: [{ evaluator_type: 'OutputEvaluator', rubric: 'rubric' }] }
    const experiment = Experiment.fromDict(dictExperiment, [OutputEvaluator])
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as OutputEvaluator
    expect(evaluator).toBeInstanceOf(OutputEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
  })

  test('test_experiment_from_dict_with_model_id', () => {
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const dictExperiment = {
      cases,
      evaluators: [
        {
          evaluator_type: 'OutputEvaluator',
          rubric: 'test rubric',
          model_id: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        },
      ],
    }
    const experiment = Experiment.fromDict(dictExperiment)

    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as OutputEvaluator
    expect(evaluator).toBeInstanceOf(OutputEvaluator)
    expect(evaluator.rubric).toBe('test rubric')
    expect(evaluator.model).toBe('anthropic.claude-3-5-sonnet-20241022-v2:0')
  })

  test('test_experiment_to_dict_from_dict_roundtrip_with_model', () => {
    const mockModel = { modelId: 'test-model-roundtrip' } as never
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const evaluator = new OutputEvaluator({ rubric: 'test rubric', model: mockModel })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })

    const experimentDict = experiment.toDict() as { evaluators: Record<string, unknown>[] }
    expect(experimentDict.evaluators[0]!.model_id).toBe('test-model-roundtrip')
    expect(experimentDict.evaluators[0]).not.toHaveProperty('model')

    const restored = Experiment.fromDict(experimentDict)
    expect(restored.evaluators).toHaveLength(1)
    const restoredEvaluator = restored.evaluators[0] as OutputEvaluator
    expect(restoredEvaluator).toBeInstanceOf(OutputEvaluator)
    expect(restoredEvaluator.model).toBe('test-model-roundtrip')
  })

  test('test_experiment_to_dict_from_dict_roundtrip_with_string_model', () => {
    const cases = [new Case({ name: 'test', input: 'hello', expectedOutput: 'world' })]
    const evaluator = new OutputEvaluator({ rubric: 'test rubric', model: 'bedrock-model-id' })
    const experiment = new Experiment({ cases, evaluators: [evaluator] })

    const experimentDict = experiment.toDict() as { evaluators: Record<string, unknown>[] }
    expect(experimentDict.evaluators[0]!.model).toBe('bedrock-model-id')

    const restored = Experiment.fromDict(experimentDict)
    expect(restored.evaluators).toHaveLength(1)
    const restoredEvaluator = restored.evaluators[0] as OutputEvaluator
    expect(restoredEvaluator).toBeInstanceOf(OutputEvaluator)
    expect(restoredEvaluator.model).toBe('bedrock-model-id')
  })

  test('test_experiment_from_dict_TrajectoryEvaluator', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const dictExperiment = {
      cases,
      evaluators: [
        {
          evaluator_type: 'TrajectoryEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    }
    const experiment = Experiment.fromDict(dictExperiment, [TrajectoryEvaluator])
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as TrajectoryEvaluator
    expect(evaluator).toBeInstanceOf(TrajectoryEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBe('model')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe('system prompt')
  })

  test('test_experiment_from_dict_TrajectoryEvaluator_defaults', () => {
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedTrajectory: ['step1', 'step2'] }),
    ]
    const dictExperiment = { cases, evaluators: [{ evaluator_type: 'TrajectoryEvaluator', rubric: 'rubric' }] }
    const experiment = Experiment.fromDict(dictExperiment, [TrajectoryEvaluator])
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as TrajectoryEvaluator
    expect(evaluator).toBeInstanceOf(TrajectoryEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
  })

  test('test_experiment_from_dict_InteractionsEvaluator', () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedInteractions: interactions }),
    ]
    const dictExperiment = {
      cases,
      evaluators: [
        {
          evaluator_type: 'InteractionsEvaluator',
          rubric: 'rubric',
          model: 'model',
          include_inputs: false,
          system_prompt: 'system prompt',
        },
      ],
    }
    const experiment = Experiment.fromDict(dictExperiment)
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as builtinEvaluators.InteractionsEvaluator
    expect(evaluator).toBeInstanceOf(builtinEvaluators.InteractionsEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBe('model')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe('system prompt')
  })

  test('test_experiment_from_dict_InteractionsEvaluator_defaults', () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const cases = [
      new Case({ name: 'test', input: 'hello', expectedOutput: 'world', expectedInteractions: interactions }),
    ]
    const dictExperiment = { cases, evaluators: [{ evaluator_type: 'InteractionsEvaluator', rubric: 'rubric' }] }
    const experiment = Experiment.fromDict(dictExperiment)
    expect(experiment.evaluators).toHaveLength(1)
    const evaluator = experiment.evaluators[0] as builtinEvaluators.InteractionsEvaluator
    expect(evaluator).toBeInstanceOf(builtinEvaluators.InteractionsEvaluator)
    expect(evaluator.rubric).toBe('rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
  })

  test.each([
    'CoherenceEvaluator',
    'ConcisenessEvaluator',
    'CorrectnessEvaluator',
    'FaithfulnessEvaluator',
    'GoalSuccessRateEvaluator',
    'HarmfulnessEvaluator',
    'HelpfulnessEvaluator',
    'InstructionFollowingEvaluator',
    'RefusalEvaluator',
    'ResponseRelevanceEvaluator',
    'StereotypingEvaluator',
    'ToolParameterAccuracyEvaluator',
    'ToolSelectionAccuracyEvaluator',
    'MultimodalCorrectnessEvaluator',
    'MultimodalFaithfulnessEvaluator',
    'MultimodalInstructionFollowingEvaluator',
    'MultimodalOutputEvaluator',
    'MultimodalOverallQualityEvaluator',
  ])('test_experiment_from_dict_builtin_evaluators_round_trip[%s]', (evaluatorType) => {
    // Built-in evaluators serialized via toJSON round-trip through fromDict without customEvaluators.
    const Cls = (builtinEvaluators as unknown as Record<string, EvaluatorCtor>)[evaluatorType]!
    const serialized = new Cls({ rubric: 'rubric' }).toJSON()
    const experiment = Experiment.fromDict({ cases: [], evaluators: [serialized] })
    expect(experiment.evaluators).toHaveLength(1)
    expect(experiment.evaluators[0]).toBeInstanceOf(Cls)
  })
})

describe('Experiment run_evaluations_async', () => {
  test('test_experiment_run_evaluations_async', async () => {
    const task = (c: Case<string, string>): string => c.input
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const case1 = new Case({ name: 'test1', input: 'world', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase, case1], evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluationsAsync(task)

    expect(new Set(report.cases.map((row) => row.evaluator))).toEqual(new Set(['MockEvaluator']))
    expect(report.scores).toHaveLength(2)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
    expect(report.testPasses.every((pass) => pass)).toBe(true)
    expect(report.overallScore).toBe(1.0)

    const experiment2 = new Experiment({
      cases: [evaluationCase],
      evaluators: [new MockEvaluator(), new MockEvaluator2()],
    })
    const report2 = await experiment2.runEvaluationsAsync(task)
    const byEvaluator: Record<string, number> = {}
    report2.cases.forEach((row, index) => {
      byEvaluator[row.evaluator as string] = report2.scores[index]!
    })
    expect(byEvaluator.MockEvaluator).toBe(1.0)
    expect(byEvaluator.MockEvaluator2).toBe(0.5)
  })

  test('test_experiment_run_evaluations_async_with_async_task', async () => {
    const asyncTask = async (c: Case<string, string>): Promise<string> => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return c.input
    }
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const case1 = new Case({ name: 'test1', input: 'world', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase, case1], evaluators: [new MockEvaluator()] })
    const report = await experiment.runEvaluationsAsync(asyncTask)

    expect(report.scores).toHaveLength(2)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
    expect(report.testPasses.every((pass) => pass)).toBe(true)
    expect(report.overallScore).toBe(1.0)
  })

  test('test_experiment_run_evaluations_async_preserves_input_order', async () => {
    const cases = Array.from(
      { length: 10 },
      (_, i) => new Case({ name: `case_${i}`, input: `input_${i}`, expectedOutput: `input_${i}` }),
    )
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    let counter = 0
    const variableDelayTask = async (c: Case<string, string>): Promise<string> => {
      // Deterministic but out-of-order-ish delays so completion order differs from input order.
      const delay = 10 + ((counter++ * 37) % 90)
      await new Promise((resolve) => setTimeout(resolve, delay))
      return c.input
    }

    const report = await experiment.runEvaluationsAsync(variableDelayTask, { maxWorkers: 5 })

    report.cases.forEach((caseData, i) => {
      expect(caseData.name).toBe(`case_${i}`)
      expect(caseData.input).toBe(`input_${i}`)
    })
  })

  test('test_experiment_run_evaluations_async_with_errors', async () => {
    const failingTask = (c: Case<string, string>): string => {
      if (c.input === 'hello') throw new Error('Test error')
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const case1 = new Case({ name: 'test1', input: 'world', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase, case1], evaluators: [new MockEvaluator()] })
    const report = await experiment.runEvaluationsAsync(failingTask)

    expect(report.scores).toHaveLength(2)
    expect(report.scores).toContain(0.0)
    expect(report.scores).toContain(1.0)
    const errorReasons = report.reasons.filter((r) => r.includes('Test error'))
    expect(errorReasons).toHaveLength(1)
  })

  test('test_experiment_run_evaluations_with_interactions', async () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['test message'] }]
    const evaluationCase = new Case({
      name: 'test',
      input: 'hello',
      expectedOutput: 'world',
      expectedInteractions: interactions,
    })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const taskWithInteractions = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      interactions,
    })

    const report = await experiment.runEvaluations(taskWithInteractions)

    expect(report.cases).toHaveLength(1)
    expect(report.cases[0]!.actual_interactions).toEqual([
      { node_name: 'agent1', dependencies: [], messages: ['test message'] },
    ])
    expect(report.cases[0]!.expected_interactions).toEqual([
      { node_name: 'agent1', dependencies: [], messages: ['test message'] },
    ])
  })
})

describe('Experiment tracing', () => {
  test('test_experiment_init_always_initializes_tracer', () => {
    const experiment = new Experiment({ cases: [], evaluators: [new MockEvaluator()] })
    expect(experiment.tracer).toBeDefined()
  })

  test('test_experiment_run_evaluations_creates_spans', async () => {
    const evaluationCase = new Case({ name: 'test_case', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, startCalls, spans } = makeRecordingTracer()
    experiment.tracer = tracer

    await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(startCalls.length).toBeGreaterThan(0)
    expect(spans.some((span) => span.setAttributesCalls.length > 0)).toBe(true)
  })

  test('test_experiment_run_evaluations_records_exception_in_span', async () => {
    const evaluationCase = new Case({ name: 'test_case', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const failingTask = (): string => {
      throw new Error('Test error')
    }

    const report = await experiment.runEvaluations(failingTask)

    expect(report.scores).toHaveLength(1)
    expect(report.scores[0]).toBe(0)
    expect(report.testPasses[0]).toBe(false)
    expect(report.reasons[0]).toContain('Test error')
  })

  test('test_experiment_run_evaluations_with_unnamed_case', async () => {
    const evaluationCase = new Case({ input: 'hello', expectedOutput: 'hello' }) // No name
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.scores[0]).toBe(1.0)
  })

  test('test_experiment_run_evaluations_with_trajectory_in_span', async () => {
    // Test that run_evaluations includes trajectory in span attributes
    const evaluationCase = new Case({ name: 'test_case', input: 'hello', expectedOutput: 'world' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, spans } = makeRecordingTracer()
    experiment.tracer = tracer

    const taskWithTrajectory = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      trajectory: ['step1', 'step2'],
    })

    await experiment.runEvaluations(taskWithTrajectory)

    // Check that set_attributes was called
    expect(spans.some((span) => span.setAttributesCalls.length > 0)).toBe(true)
  })

  test('test_experiment_run_evaluations_with_interactions_in_span', async () => {
    // Test that run_evaluations includes interactions in span attributes
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const evaluationCase = new Case({
      name: 'test_case',
      input: 'hello',
      expectedOutput: 'world',
      expectedInteractions: interactions,
    })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, spans } = makeRecordingTracer()
    experiment.tracer = tracer

    const taskWithInteractions = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      interactions,
    })

    await experiment.runEvaluations(taskWithInteractions)

    // Check that set_attributes was called
    expect(spans.some((span) => span.setAttributesCalls.length > 0)).toBe(true)
  })

  test('test_experiment_run_evaluations_async_creates_spans', async () => {
    const evaluationCase = new Case({ name: 'async_test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, startCalls } = makeRecordingTracer()
    experiment.tracer = tracer

    await experiment.runEvaluationsAsync(async (c: Case<string, string>) => c.input)

    expect(startCalls).toHaveLength(3)

    expect(startCalls[0]!.name).toBe('execute_case async_test')
    expect(startCalls[0]!.attributes['gen_ai.evaluation.case.name']).toBe('async_test')
    expect(startCalls[0]!.attributes['gen_ai.evaluation.case.input']).toBe('"hello"')

    expect(startCalls[1]!.name).toBe('task_execution async_test')
    expect(startCalls[1]!.attributes['gen_ai.evaluation.task.type']).toBe('agent_task')
    expect(startCalls[1]!.attributes['gen_ai.evaluation.case.name']).toBe('async_test')

    expect(startCalls[2]!.name).toBe('evaluator MockEvaluator')
    expect(startCalls[2]!.attributes['gen_ai.evaluation.name']).toBe('MockEvaluator')
    expect(startCalls[2]!.attributes['gen_ai.evaluation.case.name']).toBe('async_test')
  })

  test('test_experiment_run_evaluations_async_data_attrs_on_task_span', async () => {
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, startCalls, spans } = makeRecordingTracer()
    experiment.tracer = tracer

    await experiment.runEvaluationsAsync(async (c: Case<string, string>) => c.input)

    const caseSpan = spans[startCalls.findIndex((call) => call.name.startsWith('execute_case'))]!
    const taskSpan = spans[startCalls.findIndex((call) => call.name.startsWith('task_execution'))]!

    expect(taskSpan.setAttributesCalls).toHaveLength(1)
    const dataAttrs = taskSpan.setAttributesCalls[0]!
    expect(dataAttrs).toHaveProperty('gen_ai.evaluation.data.input')
    expect(dataAttrs).toHaveProperty('gen_ai.evaluation.data.expected_output')
    expect(dataAttrs).toHaveProperty('gen_ai.evaluation.data.actual_output')
    expect(dataAttrs).toHaveProperty('gen_ai.evaluation.data.has_trajectory')
    expect(dataAttrs).toHaveProperty('gen_ai.evaluation.data.has_interactions')

    for (const attrs of caseSpan.setAttributesCalls) {
      expect(attrs).not.toHaveProperty('gen_ai.evaluation.data.input')
    }
  })

  test('test_experiment_run_evaluations_async_records_exception', async () => {
    const evaluationCase = new Case({ name: 'async_test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const failingAsyncTask = async (): Promise<string> => {
      throw new Error('Async test error')
    }

    const report = await experiment.runEvaluationsAsync(failingAsyncTask)

    expect(report.scores).toHaveLength(1)
    expect(report.scores[0]).toBe(0)
    expect(report.reasons[0]).toContain('Async test error')
  })

  test('test_experiment_run_evaluations_async_with_dict_output', async () => {
    const interactions = [{ nodeName: 'agent1', dependencies: [], messages: ['hello'] }]
    const evaluationCase = new Case({
      name: 'async_test',
      input: 'hello',
      expectedOutput: 'world',
      expectedInteractions: interactions,
    })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })
    const { tracer, spans } = makeRecordingTracer()
    experiment.tracer = tracer

    const asyncTaskWithDict = async (c: Case<string, string>): Promise<TaskOutput<string, string>> => ({
      output: c.input,
      trajectory: ['step1'],
      interactions,
    })

    await experiment.runEvaluationsAsync(asyncTaskWithDict)

    const allAttrs = spans.flatMap((span) => span.setAttributesCalls)
    expect(allAttrs.some((attrs) => 'gen_ai.evaluation.data.has_trajectory' in attrs)).toBe(true)
    expect(allAttrs.some((attrs) => 'gen_ai.evaluation.data.has_interactions' in attrs)).toBe(true)
  })

  test('test_experiment_run_evaluations_multiple_cases', async () => {
    const cases = [
      new Case({ name: 'case1', input: 'hello', expectedOutput: 'hello' }),
      new Case({ name: 'case2', input: 'world', expectedOutput: 'world' }),
    ]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.scores).toHaveLength(2)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
  })

  test('test_experiment_run_evaluations_evaluator_error_isolated', async () => {
    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({
      cases: [evaluationCase],
      evaluators: [new MockEvaluator(), new ThrowingEvaluator()],
    })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.scores).toHaveLength(2)

    const rowsByEvaluator: Record<string, number> = {}
    report.cases.forEach((row, i) => {
      rowsByEvaluator[row.evaluator as string] = i
    })
    const mockIdx = rowsByEvaluator.MockEvaluator!
    const throwingIdx = rowsByEvaluator.ThrowingEvaluator!

    expect(report.scores[mockIdx]).toBe(1.0)
    expect(report.testPasses[mockIdx]).toBe(true)
    expect(report.reasons[mockIdx]).toBe('Mock evaluation')

    expect(report.scores[throwingIdx]).toBe(0)
    expect(report.testPasses[throwingIdx]).toBe(false)
    expect(report.reasons[throwingIdx]).toContain('Evaluator error')
    expect(report.reasons[throwingIdx]).toContain('Evaluator exploded')
  })
})

describe('isThrottlingError', () => {
  test('testis_throttling_error_detects_model_throttled_exception', () => {
    const exc = new ModelThrottledError('Too many tokens')
    expect(isThrottlingError(exc)).toBe(true)
  })

  test('testis_throttling_error_detects_event_loop_exception', () => {
    // Test that EventLoopException is detected as throttling error
    const exc = new EventLoopError(new Error('Throttling'), {})
    expect(isThrottlingError(exc)).toBe(true)
  })

  test('testis_throttling_error_detects_botocore_throttling', () => {
    class ThrottlingException extends Error {
      override name = 'ThrottlingException'
    }
    const exc = new ThrottlingException('Rate limit exceeded')
    expect(isThrottlingError(exc)).toBe(true)
  })

  test('testis_throttling_error_detects_client_error_with_codes', () => {
    const throttlingCodes = [
      'ThrottlingException',
      'TooManyRequestsException',
      'RequestLimitExceeded',
      'ServiceUnavailable',
      'ProvisionedThroughputExceededException',
    ]
    for (const code of throttlingCodes) {
      const exc = Object.assign(new Error('Test'), { name: code })
      expect(isThrottlingError(exc)).toBe(true)
    }
  })

  test('testis_throttling_error_ignores_regular_exceptions', () => {
    const regularExceptions = [new Error('Invalid input'), new RangeError('Runtime error'), new TypeError('Type error')]
    for (const exc of regularExceptions) {
      expect(isThrottlingError(exc)).toBe(false)
    }
  })

  test('testis_throttling_error_ignores_client_error_non_throttling', () => {
    const exc = Object.assign(new Error('Invalid'), { name: 'ValidationException' })
    expect(isThrottlingError(exc)).toBe(false)
  })
})

describe('Experiment throttling retry', () => {
  const originalConfig = { ...throttlingRetryConfig }
  beforeEach(() => {
    Object.assign(throttlingRetryConfig, originalConfig)
  })
  afterEach(() => {
    Object.assign(throttlingRetryConfig, originalConfig)
  })

  test('test_experiment_run_evaluations_retries_on_throttling', async () => {
    let callCount = 0
    const throttlingTask = (c: Case<string, string>): string => {
      callCount += 1
      if (callCount <= 2) throw new ModelThrottledError('Too many tokens')
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluations(throttlingTask)

    expect(callCount).toBe(3)
    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  test('test_experiment_run_evaluations_fails_after_max_retries', async () => {
    let callCount = 0
    const alwaysThrottlingTask = (): string => {
      callCount += 1
      throw new ModelThrottledError('Too many tokens')
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.maxRetryAttempts = 3
    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluations(alwaysThrottlingTask)

    expect(callCount).toBe(3)
    expect(report.scores[0]).toBe(0)
    expect(report.testPasses[0]).toBe(false)
    expect(report.reasons[0]).toContain('An error occurred')
  })

  test('test_experiment_run_evaluations_no_retry_on_non_throttling', async () => {
    let callCount = 0
    const nonThrottlingErrorTask = (): string => {
      callCount += 1
      throw new Error('Invalid input')
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations(nonThrottlingErrorTask)

    expect(callCount).toBe(1)
    expect(report.scores[0]).toBe(0)
    expect(report.reasons[0]).toContain('Invalid input')
  })

  test('test_experiment_run_evaluations_exponential_backoff', async () => {
    const sleepDelays: number[] = []
    throttlingRetryConfig.sleep = async (delay: number) => {
      sleepDelays.push(delay)
    }

    let callCount = 0
    const throttlingTask = (c: Case<string, string>): string => {
      callCount += 1
      if (callCount <= 3) throw new ModelThrottledError('Too many tokens')
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.initialRetryDelay = 1
    throttlingRetryConfig.maxRetryDelay = 10
    await experiment.runEvaluations(throttlingTask)

    expect(sleepDelays).toHaveLength(3)
    expect(sleepDelays[0]).toBe(1)
    expect(sleepDelays[1]).toBe(2)
    expect(sleepDelays[2]).toBe(4)
  })

  test('test_experiment_run_evaluations_evaluator_retries_on_throttling', async () => {
    class ThrottlingEvaluator extends Evaluator<string, string> {
      callCount = 0
      override evaluate(): EvaluationOutput[] {
        this.callCount += 1
        if (this.callCount <= 2) throw new ModelThrottledError('Too many tokens')
        return [{ score: 1.0, testPass: true, reason: 'Success after retry' }]
      }
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const evaluator = new ThrottlingEvaluator()
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [evaluator] })

    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(evaluator.callCount).toBe(3)
    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  test('test_experiment_run_evaluations_async_retries_on_throttling', async () => {
    let callCount = 0
    const throttlingTask = async (c: Case<string, string>): Promise<string> => {
      callCount += 1
      if (callCount <= 2) throw new ModelThrottledError('Too many tokens')
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluationsAsync(throttlingTask, { maxWorkers: 1 })

    expect(callCount).toBe(3)
    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  test('test_experiment_run_evaluations_async_fails_after_max_retries', async () => {
    let callCount = 0
    const alwaysThrottlingTask = async (): Promise<string> => {
      callCount += 1
      throw new ModelThrottledError('Too many tokens')
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.maxRetryAttempts = 3
    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluationsAsync(alwaysThrottlingTask, { maxWorkers: 1 })

    expect(callCount).toBe(3)
    expect(report.scores[0]).toBe(0)
    expect(report.testPasses[0]).toBe(false)
    expect(report.reasons[0]).toContain('An error occurred')
  })

  test('test_experiment_run_evaluations_async_no_retry_on_non_throttling', async () => {
    let callCount = 0
    const nonThrottlingErrorTask = async (): Promise<string> => {
      callCount += 1
      throw new Error('Invalid input')
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluationsAsync(nonThrottlingErrorTask, { maxWorkers: 1 })

    expect(callCount).toBe(1)
    expect(report.scores[0]).toBe(0)
    expect(report.reasons[0]).toContain('Invalid input')
  })

  test('test_experiment_run_evaluations_async_exponential_backoff', async () => {
    const sleepDelays: number[] = []
    throttlingRetryConfig.sleep = async (delay: number) => {
      sleepDelays.push(delay)
    }

    let callCount = 0
    const throttlingTask = async (c: Case<string, string>): Promise<string> => {
      callCount += 1
      if (callCount <= 3) throw new ModelThrottledError('Too many tokens')
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [new MockEvaluator()] })

    throttlingRetryConfig.initialRetryDelay = 1
    throttlingRetryConfig.maxRetryDelay = 10
    await experiment.runEvaluationsAsync(throttlingTask, { maxWorkers: 1 })

    const retryDelays = sleepDelays.filter((d) => d >= 1)
    expect(retryDelays).toHaveLength(3)
    expect(retryDelays[0]).toBe(1)
    expect(retryDelays[1]).toBe(2)
    expect(retryDelays[2]).toBe(4)
  })

  test('test_experiment_run_evaluations_async_evaluator_retries', async () => {
    class AsyncThrottlingEvaluator extends Evaluator<string, string> {
      callCount = 0
      override async evaluateAsync(): Promise<EvaluationOutput[]> {
        this.callCount += 1
        if (this.callCount <= 2) throw new ModelThrottledError('Too many tokens')
        return [{ score: 1.0, testPass: true, reason: 'Success after retry' }]
      }
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const evaluator = new AsyncThrottlingEvaluator()
    const experiment = new Experiment({ cases: [evaluationCase], evaluators: [evaluator] })

    throttlingRetryConfig.initialRetryDelay = 0.01
    throttlingRetryConfig.maxRetryDelay = 0.02
    const report = await experiment.runEvaluationsAsync(async (c: Case<string, string>) => c.input, { maxWorkers: 1 })

    expect(evaluator.callCount).toBe(3)
    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  test('test_experiment_run_evaluations_async_task_executed_once_with_retry', async () => {
    let taskCallCount = 0
    const countingTask = async (c: Case<string, string>): Promise<string> => {
      taskCallCount += 1
      return c.input
    }

    const evaluationCase = new Case({ name: 'test', input: 'hello', expectedOutput: 'hello' })
    const experiment = new Experiment({
      cases: [evaluationCase],
      evaluators: [new MockEvaluator(), new MockEvaluator2()],
    })

    await experiment.runEvaluationsAsync(countingTask, { maxWorkers: 1 })

    expect(taskCallCount).toBe(1)
  })
})

// Simulate an agent that processes queries and uses tools.
function simulateAgent(evaluationCase: Case<any, any>): TaskOutput<string, string> {
  const knowledge: Record<string, { response: string; toolsUsed: string[] }> = {
    'What is the capital of France?': {
      response: 'The capital of France is Paris.',
      toolsUsed: ['knowledge_base', 'formatter'],
    },
    'What is 2+2?': {
      response: '2+2 equals 4.',
      toolsUsed: ['calculator'],
    },
  }
  const result = knowledge[evaluationCase.input] ?? {
    response: `I don't know about: ${evaluationCase.input}`,
    toolsUsed: [],
  }
  return { output: result.response, trajectory: result.toolsUsed }
}

describe('Experiment deterministic evaluators', () => {
  test('test_deterministic_evaluator_alongside_mock_evaluator', async () => {
    const cases = [
      new Case({
        name: 'geography',
        input: 'What is the capital of France?',
        expectedOutput: 'The capital of France is Paris.',
      }),
      new Case({ name: 'math', input: 'What is 2+2?', expectedOutput: '2+2 equals 4.' }),
    ]
    const experiment = new Experiment<string, string>({ cases, evaluators: [new Equals(), new MockEvaluator()] })
    const report = await experiment.runEvaluations(simulateAgent)

    expect(report.scores).toHaveLength(4)
    expect(report.overallScore).toBe(1.0)

    const byEvaluator: Record<string, [number, boolean][]> = { Equals: [], MockEvaluator: [] }
    report.cases.forEach((row, index) => {
      byEvaluator[row.evaluator as string]!.push([report.scores[index]!, report.testPasses[index]!])
    })
    expect(byEvaluator.Equals).toEqual([
      [1.0, true],
      [1.0, true],
    ])
    expect(byEvaluator.MockEvaluator).toEqual([
      [1.0, true],
      [1.0, true],
    ])
  })

  test('test_deterministic_evaluator_alongside_mock_evaluator_async', async () => {
    const cases = [
      new Case({
        name: 'geography',
        input: 'What is the capital of France?',
        expectedOutput: 'The capital of France is Paris.',
      }),
    ]
    const experiment = new Experiment<string, string>({ cases, evaluators: [new Equals(), new MockEvaluator()] })
    const report = await experiment.runEvaluationsAsync(simulateAgent)

    expect(report.scores).toHaveLength(2)
    expect(report.scores).toEqual([1.0, 1.0])
    expect(report.testPasses).toEqual([true, true])
  })

  test('test_multiple_deterministic_evaluators_in_experiment', async () => {
    const cases = [
      new Case({
        name: 'geography',
        input: 'What is the capital of France?',
        expectedOutput: 'The capital of France is Paris.',
      }),
    ]
    const experiment = new Experiment<string, string>({
      cases,
      evaluators: [new Equals(), new Contains({ value: 'Paris' }), new StartsWith({ value: 'The capital' })],
    })
    const report = await experiment.runEvaluations(simulateAgent)

    expect(report.scores).toHaveLength(3)
    expect(report.scores).toEqual([1.0, 1.0, 1.0])
    expect(report.testPasses).toEqual([true, true, true])
    expect(new Set(report.cases.map((row) => row.evaluator))).toEqual(new Set(['Equals', 'Contains', 'StartsWith']))
  })

  test('test_tool_called_evaluator_with_trajectory_task', async () => {
    const cases = [
      new Case({
        name: 'math_with_tools',
        input: 'What is 2+2?',
        expectedOutput: '2+2 equals 4.',
        expectedTrajectory: ['calculator'],
      }),
    ]
    const experiment = new Experiment({
      cases,
      evaluators: [new ToolCalled({ toolName: 'calculator' }), new Contains({ value: '4' })],
    }) as Experiment<string, string>
    const report = await experiment.runEvaluations(simulateAgent)

    expect(report.scores).toHaveLength(2)

    const rowsByEvaluator: Record<string, number> = {}
    report.cases.forEach((row, i) => {
      rowsByEvaluator[row.evaluator as string] = i
    })
    expect(report.scores[rowsByEvaluator.ToolCalled!]).toBe(1.0)
    expect(report.testPasses[rowsByEvaluator.ToolCalled!]).toBe(true)
    expect(report.scores[rowsByEvaluator.Contains!]).toBe(1.0)
    expect(report.testPasses[rowsByEvaluator.Contains!]).toBe(true)
  })

  test('test_tool_called_evaluator_tool_not_found', async () => {
    const cases = [
      new Case({
        name: 'geography_no_calc',
        input: 'What is the capital of France?',
        expectedTrajectory: ['calculator'],
      }),
    ]
    const experiment = new Experiment<any, any>({ cases, evaluators: [new ToolCalled({ toolName: 'calculator' })] })
    const report = await experiment.runEvaluations(simulateAgent)

    expect(report.scores).toEqual([0.0])
    expect(report.testPasses).toEqual([false])
  })

  test('test_deterministic_evaluator_from_dict_round_trip', async () => {
    const cases = [
      new Case({
        name: 'geography',
        input: 'What is the capital of France?',
        expectedOutput: 'The capital of France is Paris.',
      }),
    ]
    const experiment = new Experiment({
      cases,
      evaluators: [
        new Equals(),
        new Contains({ value: 'Paris', caseSensitive: false }),
        new StartsWith({ value: 'The capital' }),
        new ToolCalled({ toolName: 'knowledge_base' }),
      ],
    })

    const data = experiment.toDict()
    const restored = Experiment.fromDict(data)

    expect(restored.evaluators).toHaveLength(4)
    expect(restored.evaluators[0]!.getTypeName()).toBe('Equals')
    expect(restored.evaluators[1]!.getTypeName()).toBe('Contains')
    expect(restored.evaluators[2]!.getTypeName()).toBe('StartsWith')
    expect(restored.evaluators[3]!.getTypeName()).toBe('ToolCalled')

    expect((restored.evaluators[1] as Contains).value).toBe('Paris')
    expect((restored.evaluators[1] as Contains).caseSensitive).toBe(false)
    expect((restored.evaluators[3] as ToolCalled).toolName).toBe('knowledge_base')

    const originalReport = await experiment.runEvaluations(simulateAgent)
    const restoredReport = await restored.runEvaluations(simulateAgent)

    expect(originalReport.scores).toEqual(restoredReport.scores)
    expect(originalReport.testPasses).toEqual(restoredReport.testPasses)
  })

  test('test_deterministic_evaluator_error_isolation', async () => {
    const cases = [
      new Case({
        name: 'geography',
        input: 'What is the capital of France?',
        expectedOutput: 'The capital of France is Paris.',
      }),
    ]
    const experiment = new Experiment<string, string>({ cases, evaluators: [new ThrowingEvaluator(), new Equals()] })
    const report = await experiment.runEvaluations(simulateAgent)

    const rowsByEvaluator: Record<string, number> = {}
    report.cases.forEach((row, i) => {
      rowsByEvaluator[row.evaluator as string] = i
    })
    const throwIdx = rowsByEvaluator.ThrowingEvaluator!
    const eqIdx = rowsByEvaluator.Equals!

    expect(report.scores[throwIdx]).toBe(0)
    expect(report.testPasses[throwIdx]).toBe(false)
    expect(report.reasons[throwIdx]).toContain('Evaluator exploded')

    expect(report.scores[eqIdx]).toBe(1.0)
    expect(report.testPasses[eqIdx]).toBe(true)
  })
})

class DictEvaluationDataStore implements EvaluationDataStore {
  private data = new Map<string, EvaluationData>()
  load(caseName: string): EvaluationData | null {
    return this.data.get(caseName) ?? null
  }
  save(caseName: string, result: EvaluationData): void {
    this.data.set(caseName, result)
  }
}

describe('TestEvaluationDataStore', () => {
  test('test_run_evaluations_with_store_saves_results', async () => {
    const store = new DictEvaluationDataStore()
    let taskCallCount = 0
    const countingTask = (c: Case<string, string>): string => {
      taskCallCount += 1
      return c.input
    }

    const cases = [new Case({ name: 'case1', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    await experiment.runEvaluations(countingTask, { evaluationDataStore: store })

    expect(taskCallCount).toBe(1)
    const loaded = store.load('case1')
    expect(loaded).not.toBeNull()
    expect(loaded!.actualOutput).toBe('hello')
  })

  test('test_run_evaluations_with_store_loads_cached_results', async () => {
    const store = new DictEvaluationDataStore()
    const cachedData: EvaluationData = {
      input: 'hello',
      actualOutput: 'hello',
      name: 'case1',
      expectedOutput: 'hello',
    }
    store.save('case1', cachedData)

    let taskCallCount = 0
    const countingTask = (c: Case<string, string>): string => {
      taskCallCount += 1
      return c.input
    }

    const cases = [new Case({ name: 'case1', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations(countingTask, { evaluationDataStore: store })

    expect(taskCallCount).toBe(0)
    expect(report.scores[0]).toBe(1.0)
  })

  test('test_run_evaluations_with_store_requires_case_names', async () => {
    const store = new DictEvaluationDataStore()
    const cases = [new Case({ input: 'hello', expectedOutput: 'hello' })] // no name
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    await expect(
      experiment.runEvaluations((c: Case<string, string>) => c.input, { evaluationDataStore: store }),
    ).rejects.toThrow(/name/)
  })

  test('test_run_evaluations_with_store_requires_unique_names', async () => {
    const store = new DictEvaluationDataStore()
    const cases = [
      new Case({ name: 'dupe', input: 'a', expectedOutput: 'a' }),
      new Case({ name: 'dupe', input: 'b', expectedOutput: 'b' }),
    ]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    await expect(
      experiment.runEvaluations((c: Case<string, string>) => c.input, { evaluationDataStore: store }),
    ).rejects.toThrow(/unique/)
  })

  test('test_run_evaluations_without_store_unchanged', async () => {
    const cases = [new Case({ name: 'case1', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.scores[0]).toBe(1.0)
  })
})

class MockTraceProvider extends TraceProvider {
  callCount = 0
  calledSessionIds: string[] = []
  constructor(private readonly data: Record<string, TaskOutput>) {
    super()
  }
  override async getEvaluationData(sessionId: string): Promise<TaskOutput> {
    this.callCount += 1
    this.calledSessionIds.push(sessionId)
    return this.data[sessionId]!
  }
}

describe('TestProviderIntegration', () => {
  test('test_run_evaluations_with_provider', async () => {
    const cases = [
      new Case({ name: 'c1', sessionId: 'sess-1', input: 'hello', expectedOutput: 'hello' }),
      new Case({ name: 'c2', sessionId: 'sess-2', input: 'foo', expectedOutput: 'foo' }),
    ]
    const provider = new MockTraceProvider({ 'sess-1': { output: 'hello' }, 'sess-2': { output: 'foo' } })
    const experiment = new Experiment<unknown, unknown>({ cases, evaluators: [new MockEvaluator()] })

    // provider.asTask() returns an async fn; async tasks go through runEvaluationsAsync.
    const report = await experiment.runEvaluationsAsync(provider.asTask())

    expect(provider.callCount).toBe(2)
    expect(new Set(provider.calledSessionIds)).toEqual(new Set(['sess-1', 'sess-2']))
    expect(report.scores).toEqual([1.0, 1.0])
  })

  test('test_run_evaluations_async_with_provider', async () => {
    const cases = [new Case({ name: 'c1', sessionId: 'sess-1', input: 'hello', expectedOutput: 'hello' })]
    const provider = new MockTraceProvider({ 'sess-1': { output: 'hello' } })
    const experiment = new Experiment<unknown, unknown>({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluationsAsync(provider.asTask())

    expect(provider.callCount).toBe(1)
    expect(provider.calledSessionIds).toEqual(['sess-1'])
    expect(report.scores).toEqual([1.0])
  })

  test('test_run_evaluations_with_provider_and_data_store_caches', async () => {
    const store = new DictEvaluationDataStore()
    const cachedData: EvaluationData = { input: 'hello', actualOutput: 'hello', name: 'c1', expectedOutput: 'hello' }
    store.save('c1', cachedData)

    const provider = new MockTraceProvider({ 'sess-1': { output: 'hello' } })
    const cases = [new Case({ name: 'c1', sessionId: 'sess-1', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment<unknown, unknown>({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluationsAsync(provider.asTask(), { evaluationDataStore: store })

    expect(provider.callCount).toBe(0)
    expect(report.scores).toEqual([1.0])
  })

  test('test_run_evaluations_with_task_positional_arg_unchanged', async () => {
    const cases = [new Case({ name: 'c1', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.scores).toEqual([1.0])
  })
})

describe('TestDiagnoseOnFailure', () => {
  function makeSession(): Session {
    const now = new Date()
    const info = new SpanInfo({
      sessionId: 'sess_1',
      spanId: 'span_1',
      traceId: 'trace_1',
      startTime: now,
      endTime: now,
    })
    const spans = [
      new AgentInvocationSpan({
        spanInfo: info,
        userPrompt: 'Hello',
        agentResponse: 'Hi',
        availableTools: [new ToolConfig({ name: 'search' })],
      }),
    ]
    return new Session({
      sessionId: 'sess_1',
      traces: [new Trace({ traceId: 'trace_1', sessionId: 'sess_1', spans })],
    })
  }

  test('test_diagnosis_disabled_when_no_diagnosis_config', async () => {
    const cases = [new Case({ name: 'fail', input: 'foo', expectedOutput: 'bar' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()] })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.diagnoses).toEqual([null])
    expect(report.recommendations).toEqual([null])
  })

  test('test_diagnosis_config_on_failure_calls_diagnosis_for_failing_case', async () => {
    const diagnosisSpy = vi
      .spyOn(Experiment.prototype as unknown as { runDiagnosis: () => Promise<unknown> }, 'runDiagnosis')
      .mockResolvedValue({
        diagnosis: {
          session_id: 'sess_1',
          failures: [{ span_id: 's1', category: ['error'], confidence: [0.9], evidence: ['e'] }],
          root_causes: [],
        },
        recommendation: 'Add disambiguation instructions',
      })

    const session = makeSession()
    const cases = [new Case({ name: 'fail', input: 'foo', expectedOutput: 'bar' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()], diagnosisConfig: {} as never })

    const taskReturningSession = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      trajectory: session,
    })

    const report = await experiment.runEvaluations(taskReturningSession)

    expect(report.diagnoses[0]).not.toBeNull()
    expect((report.diagnoses[0] as Record<string, unknown>).session_id).toBe('sess_1')
    expect(report.recommendations[0]).toBe('Add disambiguation instructions')
    expect(diagnosisSpy).toHaveBeenCalledOnce()
    diagnosisSpy.mockRestore()
  })

  test('test_diagnosis_config_on_failure_skips_passing_case', async () => {
    const diagnosisSpy = vi.spyOn(
      Experiment.prototype as unknown as { runDiagnosis: () => Promise<unknown> },
      'runDiagnosis',
    )
    const cases = [new Case({ name: 'pass', input: 'hello', expectedOutput: 'hello' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()], diagnosisConfig: {} as never })

    const report = await experiment.runEvaluations((c: Case<string, string>) => c.input)

    expect(report.diagnoses).toEqual([null])
    expect(report.recommendations).toEqual([null])
    expect(diagnosisSpy).not.toHaveBeenCalled()
    diagnosisSpy.mockRestore()
  })

  test('test_diagnosis_config_returns_none_for_non_session_trajectory', async () => {
    const cases = [new Case({ name: 'fail', input: 'foo', expectedOutput: 'bar' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()], diagnosisConfig: {} as never })

    const taskWithListTrajectory = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      trajectory: ['step1', 'step2'],
    })

    const report = await experiment.runEvaluations(taskWithListTrajectory)

    expect(report.diagnoses).toEqual([null])
    expect(report.recommendations).toEqual([null])
  })

  test('test_diagnosis_config_with_multiple_evaluators', async () => {
    const diagnosisSpy = vi
      .spyOn(Experiment.prototype as unknown as { runDiagnosis: () => Promise<unknown> }, 'runDiagnosis')
      .mockResolvedValue({
        diagnosis: { session_id: 's1', failures: [], root_causes: [] },
        recommendation: 'Fix the prompt',
      })
    const session = makeSession()

    class AlwaysFailEvaluator extends Evaluator<string, string> {
      override evaluate(): EvaluationOutput[] {
        return [{ score: 0.0, testPass: false, reason: 'fail' }]
      }
    }

    const cases = [new Case({ name: 'fail', input: 'foo', expectedOutput: 'bar' })]
    const experiment = new Experiment({
      cases,
      evaluators: [new AlwaysFailEvaluator(), new MockEvaluator2()],
      diagnosisConfig: {} as never,
    })

    const taskWithSession = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      trajectory: session,
    })

    const report = await experiment.runEvaluations(taskWithSession)

    expect(report.scores).toHaveLength(2)
    const rowsByEvaluator: Record<string, number> = {}
    report.cases.forEach((row, i) => {
      rowsByEvaluator[row.evaluator as string] = i
    })
    const af = rowsByEvaluator.AlwaysFailEvaluator!
    const m2 = rowsByEvaluator.MockEvaluator2!
    expect(report.diagnoses[af]).toEqual(report.diagnoses[m2])
    expect(report.recommendations[af]).toBe('Fix the prompt')
    expect(report.recommendations[m2]).toBe('Fix the prompt')
    expect(diagnosisSpy).toHaveBeenCalledOnce()
    diagnosisSpy.mockRestore()
  })

  test('test_diagnosis_exception_returns_none', async () => {
    const detectors = await import('./detectors/index.js')
    const diagnoseSpy = vi.spyOn(detectors, 'diagnoseSession').mockRejectedValue(new Error('LLM unavailable'))
    const session = makeSession()

    const cases = [new Case({ name: 'fail', input: 'foo', expectedOutput: 'bar' })]
    const experiment = new Experiment({ cases, evaluators: [new MockEvaluator()], diagnosisConfig: {} as never })

    const taskWithSession = (c: Case<string, string>): TaskOutput<string, string> => ({
      output: c.input,
      trajectory: session,
    })

    const report = await experiment.runEvaluations(taskWithSession)

    expect(report.diagnoses).toEqual([null])
    expect(report.recommendations).toEqual([null])
    diagnoseSpy.mockRestore()
  })
})

describe('Experiment evaluator naming', () => {
  test('test_run_evaluations_two_same_class_evaluators_with_distinct_names', async () => {
    const cases = [
      new Case({ name: 'france', input: 'france', expectedOutput: 'paris' }),
      new Case({ name: 'japan', input: 'japan', expectedOutput: 'tokyo' }),
    ]
    const experiment = new Experiment({
      cases,
      evaluators: [
        new Contains({ value: 'paris', name: 'contains_paris' }),
        new Contains({ value: 'tokyo', name: 'contains_tokyo' }),
      ],
    })

    const task = (evaluationCase: Case<any, any>): string =>
      ({ france: 'paris', japan: 'tokyo' })[evaluationCase.input as string]!

    const report = await experiment.runEvaluations(task)

    const tags = report.cases.map((row) => row.evaluator).sort()
    expect(tags).toEqual(['contains_paris', 'contains_paris', 'contains_tokyo', 'contains_tokyo'])

    expect(new Set(report.cases.map((row) => row.evaluator_type))).toEqual(new Set(['Contains']))

    const parisByCase: Record<string, boolean> = {}
    const tokyoByCase: Record<string, boolean> = {}
    report.cases.forEach((row, i) => {
      if (row.evaluator === 'contains_paris') parisByCase[row.name as string] = report.testPasses[i]!
      if (row.evaluator === 'contains_tokyo') tokyoByCase[row.name as string] = report.testPasses[i]!
    })
    expect(parisByCase).toEqual({ france: true, japan: false })
    expect(tokyoByCase).toEqual({ france: false, japan: true })
  })

  test('test_run_evaluations_rejects_duplicate_evaluator_names', async () => {
    const experiment = new Experiment({
      cases: [new Case({ name: 'c1', input: 'x' })],
      evaluators: [new Contains({ value: 'a' }), new Contains({ value: 'b' })],
    })

    await expect(experiment.runEvaluations((c: Case<any, any>) => c.input)).rejects.toThrow(
      'Evaluator names must be unique',
    )
  })

  test('test_evaluator_name_round_trips_through_to_dict_from_dict', () => {
    const experiment = new Experiment({
      cases: [new Case({ name: 'c1', input: 'x' })],
      evaluators: [new Contains({ value: 'hello', name: 'contains_hello' })],
    })

    const payload = experiment.toDict() as { evaluators: Record<string, unknown>[] }
    expect(payload.evaluators[0]!.evaluator_type).toBe('Contains')
    expect(payload.evaluators[0]!.name).toBe('contains_hello')

    const restored = Experiment.fromDict(payload)
    expect(restored.evaluators[0]!.getName()).toBe('contains_hello')
    expect(restored.evaluators[0]!.getTypeName()).toBe('Contains')
  })

  test('test_evaluator_name_default_omitted_from_to_dict', () => {
    const experiment = new Experiment({
      cases: [new Case({ name: 'c1', input: 'x' })],
      evaluators: [new Contains({ value: 'hello' })],
    })

    const payload = experiment.toDict() as { evaluators: Record<string, unknown>[] }
    expect(payload.evaluators[0]).not.toHaveProperty('name')
  })
})

// Imported to align the module surface with Python (tofu against future context-window handling).
void ContextWindowOverflowError
void tmpdir
void mkdtemp
void join
