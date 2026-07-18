import { describe, expect, expectTypeOf, test } from 'vitest'
import { Benchmark, benchmarkTarget, type BenchmarkTarget } from './benchmark.js'
import { Case } from './case.js'
import { Equals } from './evaluators/deterministic/output.js'
import { Evaluator } from './evaluators/evaluator.js'
import type { EvaluationData, EvaluationOutput } from './types/evaluation.js'

const units = {
  latency: 'ms',
  totalTokens: 'tokens',
} as const

type TestTarget = BenchmarkTarget<string, string, typeof units>

function target(run: TestTarget['run'] = (evaluationCase) => ({ output: evaluationCase.input })): TestTarget {
  return benchmarkTarget({
    measurementUnits: units,
    run,
  })
}

function benchmarkOptions(overrides: Partial<ConstructorParameters<typeof Benchmark<string, string>>[0]> = {}) {
  return {
    name: 'test-benchmark',
    cases: [new Case<string, string>({ name: 'case-a', input: 'a', expectedOutput: 'a' })],
    ...overrides,
  }
}

class CountingEvaluator extends Evaluator<string, string> {
  calls = 0

  override evaluate(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    this.calls += 1
    const passed = evaluationCase.actualOutput === evaluationCase.expectedOutput
    return [{ score: passed ? 1 : 0, testPass: passed, reason: passed ? 'matched' : 'mismatched' }]
  }
}

describe('Benchmark constructor', () => {
  test('clones cases and exposes immutable configuration views', () => {
    const original = new Case<string, string>({ name: 'case-a', input: 'a' })
    const evaluator = new Equals<string, string>()
    const benchmark = new Benchmark({
      name: 'clone-test',
      cases: [original],
      evaluators: [evaluator],
      iterations: 3,
      warmupIterations: 2,
    })

    original.input = 'changed'
    const exposedCases = benchmark.cases
    exposedCases[0]!.input = 'also-changed'

    expect(benchmark.name).toBe('clone-test')
    expect(benchmark.cases[0]!.input).toBe('a')
    expect(benchmark.evaluators).toEqual([evaluator])
    expect(benchmark.iterations).toBe(3)
    expect(benchmark.warmupIterations).toBe(2)
  })

  test.each([
    [{ ...benchmarkOptions(), name: '' }, 'Benchmark name must be a non-empty string'],
    [{ ...benchmarkOptions(), name: '   ' }, 'Benchmark name must be a non-empty string'],
    [{ ...benchmarkOptions(), cases: [] }, 'at least one Case'],
    [{ ...benchmarkOptions(), cases: [new Case({ input: 'a' })] }, 'must have a non-empty name'],
    [{ ...benchmarkOptions(), cases: [new Case({ name: '  ', input: 'a' })] }, 'must have a non-empty name'],
    [{ ...benchmarkOptions(), cases: [{} as Case<string, string>] }, 'must have a non-empty name'],
    [
      {
        ...benchmarkOptions(),
        cases: [new Case({ name: 'duplicate', input: 'a' }), new Case({ name: 'duplicate', input: 'b' })],
      },
      'Duplicates: duplicate',
    ],
    [{ ...benchmarkOptions(), iterations: 0 }, 'iterations must be an integer greater than or equal to 1'],
    [{ ...benchmarkOptions(), iterations: 1.5 }, 'iterations must be an integer'],
    [{ ...benchmarkOptions(), warmupIterations: -1 }, 'warmupIterations must be an integer'],
  ])('rejects invalid configuration', (options, message) => {
    expect(() => new Benchmark(options)).toThrow(message)
  })
})

describe('Benchmark.run', () => {
  test('runs the full matrix in balanced order with fresh case sessions', async () => {
    const cases = [
      new Case<string, string>({ name: 'case-a', input: 'a', metadata: { original: true } }),
      new Case<string, string>({ name: 'case-b', input: 'b', metadata: { original: true } }),
    ]
    const originalSessionIds = cases.map((evaluationCase) => evaluationCase.sessionId)
    const events: { target: string; caseName: string; iteration: number; sessionId: string }[] = []
    const recordingTarget = (name: string): TestTarget =>
      target((evaluationCase, context) => {
        events.push({
          target: name,
          caseName: evaluationCase.name!,
          iteration: context.iteration,
          sessionId: evaluationCase.sessionId,
        })
        evaluationCase.metadata = { mutated: true }
        return {
          output: evaluationCase.input,
          measurements: { latency: name === 'a' ? 10 : 5 },
        }
      })
    const benchmark = new Benchmark({
      name: 'matrix',
      cases,
      iterations: 2,
      warmupIterations: 1,
    })

    const report = await benchmark.run({ a: recordingTarget('a'), b: recordingTarget('b') }, { baseline: 'a' })

    expect(events.map((event) => event.target)).toEqual(['a', 'b', 'b', 'a', 'a', 'b', 'b', 'a', 'b', 'a', 'a', 'b'])
    expect(report.trials.map((trial) => `${trial.iteration}:${trial.caseName}:${trial.target}`)).toEqual([
      '0:case-a:a',
      '0:case-a:b',
      '0:case-b:b',
      '0:case-b:a',
      '1:case-a:b',
      '1:case-a:a',
      '1:case-b:a',
      '1:case-b:b',
    ])
    expect(new Set(events.map((event) => event.sessionId))).toHaveLength(12)
    expect(events.every((event) => !originalSessionIds.includes(event.sessionId))).toBe(true)
    expect(report.cases.map((evaluationCase) => evaluationCase.metadata)).toEqual([
      { original: true },
      { original: true },
    ])
    expect(report.baseline).toBe('a')
    expect(report.target('b').measurements.latency?.mean).toBe(5)
    expectTypeOf(report.measurementUnits).toMatchTypeOf<{ readonly latency: string; readonly totalTokens: string }>()
  })

  test('runs warmups without evaluating or persisting them', async () => {
    const evaluator = new CountingEvaluator()
    const calls = { a: 0, b: 0 }
    const benchmark = new Benchmark({
      ...benchmarkOptions(),
      evaluators: [evaluator],
      iterations: 2,
      warmupIterations: 2,
    })

    const report = await benchmark.run({
      a: target((evaluationCase) => {
        calls.a += 1
        return { output: evaluationCase.input }
      }),
      b: target((evaluationCase) => {
        calls.b += 1
        return { output: evaluationCase.input }
      }),
    })

    expect(calls).toEqual({ a: 4, b: 4 })
    expect(evaluator.calls).toBe(4)
    expect(report.trials).toHaveLength(4)
  })

  test('limits concurrency while preserving scheduled result order', async () => {
    let active = 0
    let maximumActive = 0
    const delayedTarget = (name: string): TestTarget =>
      target(async (evaluationCase) => {
        active += 1
        maximumActive = Math.max(maximumActive, active)
        await new Promise((resolve) => setTimeout(resolve, name === 'slow' ? 12 : 2))
        active -= 1
        return { output: evaluationCase.input }
      })
    const benchmark = new Benchmark({
      ...benchmarkOptions({
        cases: [new Case({ name: 'case-a', input: 'a' }), new Case({ name: 'case-b', input: 'b' })],
      }),
    })

    const report = await benchmark.run({ slow: delayedTarget('slow'), fast: delayedTarget('fast') }, { concurrency: 2 })

    expect(maximumActive).toBe(2)
    expect(report.trials.map((trial) => `${trial.caseName}:${trial.target}`)).toEqual([
      'case-a:slow',
      'case-a:fast',
      'case-b:fast',
      'case-b:slow',
    ])
  })

  test('isolates target and evaluator failures in trial results', async () => {
    class ThrowingEvaluator extends Evaluator<string, string> {
      override evaluate(): EvaluationOutput[] {
        throw new Error('judge failed')
      }
    }

    const benchmark = new Benchmark({
      ...benchmarkOptions(),
      evaluators: [new Equals(), new ThrowingEvaluator()],
    })
    const report = await benchmark.run({
      successful: target((evaluationCase) => ({ output: evaluationCase.input })),
      failing: target(() => {
        throw new Error('target failed')
      }),
    })

    const successful = report.trials.find((trial) => trial.target === 'successful')!
    const failing = report.trials.find((trial) => trial.target === 'failing')!
    expect(successful.status).toBe('completed')
    expect(successful.evaluations).toMatchObject([
      { evaluator: 'Equals', score: 1, testPass: true },
      { evaluator: 'ThrowingEvaluator', score: 0, testPass: false, reason: 'Evaluator error: judge failed' },
    ])
    expect(failing).toMatchObject({
      status: 'failed',
      error: 'target failed',
      evaluations: [
        { evaluator: 'Equals', score: 0, testPass: false },
        { evaluator: 'ThrowingEvaluator', score: 0, testPass: false },
      ],
    })
  })

  test.each([
    [() => ({ output: 'ok', measurements: { undeclared: 1 } }) as never, 'returned undeclared measurement undeclared'],
    [() => ({ output: 'ok', measurements: { latency: Number.NaN } }), 'latency must be a finite number'],
    [() => null as never, 'must return an object with an output field'],
  ])('records malformed target results as failed trials', async (run, message) => {
    const benchmark = new Benchmark(benchmarkOptions())
    const report = await benchmark.run({ candidate: target(run) })

    expect(report.trials[0]).toMatchObject({ status: 'failed', error: expect.stringContaining(message) })
  })

  test('supports benchmarks without evaluators', async () => {
    const benchmark = new Benchmark(benchmarkOptions())
    const report = await benchmark.run({ candidate: target() })

    expect(report.trials[0]!.evaluations).toEqual([])
    expect(report.target('candidate').quality).toBeUndefined()
  })

  test('forwards the abort signal to targets and rejects pre-aborted runs', async () => {
    const benchmark = new Benchmark(benchmarkOptions())
    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined
    const report = await benchmark.run(
      {
        candidate: target((evaluationCase, context) => {
          receivedSignal = context.signal
          return { output: evaluationCase.input }
        }),
      },
      { signal: controller.signal },
    )
    expect(report.trials[0]!.status).toBe('completed')
    expect(receivedSignal).toBe(controller.signal)

    controller.abort(new Error('cancelled by test'))
    await expect(benchmark.run({ candidate: target() }, { signal: controller.signal })).rejects.toThrow(
      'cancelled by test',
    )
  })

  test.each([
    [null as never, {}, 'targets must be an object'],
    [{}, {}, 'at least one target'],
    [{ ' ': target() }, {}, 'target names must be non-empty'],
    [{ candidate: null as never }, {}, 'target "candidate" is invalid'],
    [
      { a: target(), b: benchmarkTarget({ measurementUnits: { latency: 'seconds' }, run: () => ({ output: 'a' }) }) },
      {},
      'must declare identical measurement units',
    ],
    [{ candidate: target() }, { baseline: 'missing' }, 'Unknown baseline target'],
    [{ candidate: target() }, { concurrency: 0 }, 'concurrency must be an integer'],
  ])('rejects invalid targets and run options', async (targets, options, message) => {
    const benchmark = new Benchmark(benchmarkOptions())
    await expect(benchmark.run(targets, options as never)).rejects.toThrow(message)
  })

  test.each([
    [{ '': 'ms' }, 'non-empty measurement names'],
    [{ latency: '' }, 'non-empty measurement names'],
  ])('rejects invalid measurement declarations', async (measurementUnits, message) => {
    const benchmark = new Benchmark(benchmarkOptions())
    await expect(
      benchmark.run({
        candidate: benchmarkTarget({
          measurementUnits,
          run: () => ({ output: 'ok' }),
        }),
      }),
    ).rejects.toThrow(message)
  })
})
