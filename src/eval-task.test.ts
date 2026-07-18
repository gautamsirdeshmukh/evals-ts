/** Tests for the evalTask decorator and handlers. */

import { Agent } from '@strands-agents/sdk'
import { describe, expect, it, vi } from 'vitest'
import { Case } from './case.js'
import { EvalTaskHandler, TracedHandler, evalTask } from './eval-task-handler.js'
import { Evaluator } from './evaluators/evaluator.js'
import { Experiment } from './experiment.js'
import type { StrandsEvalsTelemetry } from './telemetry/index.js'
import type { SessionMapper } from './mappers/index.js'
import type { EvaluationData, EvaluationOutput } from './types/evaluation.js'

// Build an object that passes `result instanceof Agent` and records its invoke calls, mirroring
// Python's `MagicMock(spec=Agent)` with a stubbed `__str__` on the call return value.
function makeMockAgent(returnValue: string): { agent: Agent; invoke: ReturnType<typeof vi.fn> } {
  const agent = Object.create(Agent.prototype) as Agent
  const invoke = vi.fn(async () => ({ toString: () => returnValue }))
  Object.defineProperty(agent, 'invoke', { value: invoke })
  return { agent, invoke }
}

// Build a fully stubbed StrandsEvalsTelemetry, standing in for Python's
// `@patch(...StrandsEvalsTelemetry)`. Injected via the TracedHandler constructor.
function makeMockTelemetry(finishedSpans: unknown[] = []): {
  telemetry: StrandsEvalsTelemetry
  reset: ReturnType<typeof vi.fn>
  getFinishedSpans: ReturnType<typeof vi.fn>
} {
  const reset = vi.fn()
  const getFinishedSpans = vi.fn(() => finishedSpans)
  const telemetry = {
    inMemoryExporter: { reset, getFinishedSpans },
    forceFlush: vi.fn(async () => undefined),
  } as unknown as StrandsEvalsTelemetry
  return { telemetry, reset, getFinishedSpans }
}

describe('TestEvalTaskDecorator', () => {
  it('test_decorated_function_is_callable', () => {
    const myTask = evalTask((_case) => 'output')
    expect(typeof myTask).toBe('function')
  })

  it('test_passes_case_to_function_with_case_param', async () => {
    let receivedCase: Case | null = null

    const myTask = evalTask((evaluationCase) => {
      receivedCase = evaluationCase
      return 'output'
    })

    const evaluationCase = new Case({ name: 'test', input: 'hello' })
    await myTask(evaluationCase)
    expect(receivedCase).toBe(evaluationCase)
  })

  it('test_no_case_param_function_works', async () => {
    // Functions with no parameters are called without case.
    const myTask = evalTask(() => 'output')

    const result = await myTask(new Case({ name: 'test', input: 'hi' }))
    expect(result).toEqual({ output: 'output' })
  })

  it('test_agent_return_auto_invoked', async () => {
    // When function returns an Agent, decorator invokes it with case.input.
    const { agent, invoke } = makeMockAgent('42')

    const myTask = evalTask(() => agent)

    const result = await myTask(new Case({ name: 'test', input: 'What is 2+2?' }))
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('What is 2+2?')
    expect(result.output).toBe('42')
  })

  it('test_agent_return_with_case_param', async () => {
    // Agent returned from function with case param is also auto-invoked.
    const { agent, invoke } = makeMockAgent('answer')

    const myTask = evalTask((_case) => agent)

    const result = await myTask(new Case({ name: 'test', input: 'question' }))
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('question')
    expect(result.output).toBe('answer')
  })

  it('test_string_return_wrapped_as_dict', async () => {
    const myTask = evalTask((_case) => 'the answer')

    const result = await myTask(new Case({ name: 'test', input: 'hi' }))
    expect(result).toEqual({ output: 'the answer' })
  })

  it('test_dict_return_passed_through', async () => {
    const myTask = evalTask((_case) => ({ output: 'answer', customKey: 'value' }))

    const result = await myTask(new Case({ name: 'test', input: 'hi' }))
    expect(result).toEqual({ output: 'answer', customKey: 'value' })
  })

  it('test_works_with_experiment', async () => {
    class PassingEvaluator extends Evaluator {
      override evaluate(_evaluationCase: EvaluationData): EvaluationOutput[] {
        return [{ score: 1.0, testPass: true, reason: 'pass' }]
      }
    }

    const { agent } = makeMockAgent('output')

    const myTask = evalTask(() => agent)

    const experiment = new Experiment({
      cases: [new Case({ name: 'test', input: 'hi' })],
      evaluators: [new PassingEvaluator()],
    })
    // Python uses run_evaluations (sync); the TS evalTask wrapper is inherently async, and
    // runEvaluations rejects async tasks, so parity requires runEvaluationsAsync here.
    const report = await experiment.runEvaluationsAsync(myTask)
    expect(report.scores[0]).toBe(1.0)
  })
})

describe('TestEvalTaskHandler', () => {
  it('test_before_is_noop', () => {
    const handler = new EvalTaskHandler()
    void handler.before(new Case({ name: 'test', input: 'hi' })) // should not raise
  })

  it('test_after_wraps_string', async () => {
    const handler = new EvalTaskHandler()
    const result = await handler.after(new Case({ name: 'test', input: 'hi' }), 'output')
    expect(result).toEqual({ output: 'output' })
  })

  it('test_after_passes_dict_through', async () => {
    const handler = new EvalTaskHandler()
    const result = await handler.after(new Case({ name: 'test', input: 'hi' }), { output: 'x', extra: 'y' })
    expect(result).toEqual({ output: 'x', extra: 'y' })
  })
})

describe('TestTracedHandler', () => {
  it('test_clears_spans_on_before', () => {
    const { telemetry, reset } = makeMockTelemetry()

    const handler = new TracedHandler({ telemetry })
    handler.before(new Case({ name: 'test', input: 'hi' }))

    // Python asserts `in_memory_exporter.clear` was called once; Node's exporter uses `reset`.
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('test_after_adds_trajectory', async () => {
    const mockSpans = [{}]
    const { telemetry, getFinishedSpans } = makeMockTelemetry(mockSpans)

    const mockSession = { session: true }
    const mapToSession = vi.fn(() => mockSession)
    const mapper = { mapToSession } as unknown as SessionMapper

    const handler = new TracedHandler({ telemetry, mapper })
    const evaluationCase = new Case({ name: 'test', input: 'hi', sessionId: 'sess-1' })
    const result = await handler.after(evaluationCase, 'output')

    expect(result.output).toBe('output')
    expect(result.trajectory).toBe(mockSession)
    expect(getFinishedSpans).toHaveBeenCalled()
    expect(mapToSession).toHaveBeenCalledTimes(1)
    expect(mapToSession).toHaveBeenCalledWith(mockSpans, 'sess-1')
  })

  it('test_does_not_override_user_trajectory', async () => {
    const { telemetry } = makeMockTelemetry([])
    const mapper = { mapToSession: vi.fn(() => ({})) } as unknown as SessionMapper

    const handler = new TracedHandler({ telemetry, mapper })
    const userTrajectory = ['tool1', 'tool2']
    const result = await handler.after(new Case({ name: 'test', input: 'hi' }), {
      output: 'x',
      trajectory: userTrajectory,
    })

    expect(result.trajectory).toBe(userTrajectory)
  })

  it('test_accepts_custom_mapper', async () => {
    const { telemetry } = makeMockTelemetry([])

    const customSession = { custom: true }
    const customMapper = { mapToSession: vi.fn(() => customSession) } as unknown as SessionMapper

    const handler = new TracedHandler({ telemetry, mapper: customMapper })
    const result = await handler.after(new Case({ name: 'test', input: 'hi', sessionId: 's1' }), 'out')

    expect(customMapper.mapToSession).toHaveBeenCalledTimes(1)
    expect(result.trajectory).toBe(customSession)
  })

  it('test_full_decorator_flow', async () => {
    const { telemetry } = makeMockTelemetry([])

    const mockSession = { session: true }
    const mapper = { mapToSession: vi.fn(() => mockSession) } as unknown as SessionMapper

    const myTask = evalTask(
      (evaluationCase) => `answer to ${String(evaluationCase.input)}`,
      new TracedHandler({ telemetry, mapper }),
    )

    const result = await myTask(new Case({ name: 'test', input: 'question' }))
    expect(result.output).toBe('answer to question')
    expect(result.trajectory).toBe(mockSession)
  })
})
