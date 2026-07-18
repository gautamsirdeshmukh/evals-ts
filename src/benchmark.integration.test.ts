import { describe, expect, test } from 'vitest'
import { Benchmark, Case, benchmarkTarget } from './index.js'
import { Equals } from './evaluators/deterministic/output.js'

describe('Benchmark public API integration', () => {
  test('compares two deterministic targets across quality and mechanics', async () => {
    const benchmark = new Benchmark({
      name: 'tool-executor-comparison',
      cases: [new Case({ name: 'three-tools', input: 'run three tools', expectedOutput: 'complete' })],
      evaluators: [new Equals()],
      iterations: 2,
      warmupIterations: 1,
    })
    const measurementUnits = { latency: 'ms', totalTokens: 'tokens' } as const

    const report = await benchmark.run(
      {
        sequential: benchmarkTarget({
          measurementUnits,
          run: (_evaluationCase, context) => ({
            output: 'complete',
            measurements: { latency: 100 + context.iteration * 10, totalTokens: 50 },
          }),
        }),
        concurrent: benchmarkTarget({
          measurementUnits,
          run: (_evaluationCase, context) => ({
            output: 'complete',
            measurements: { latency: 60 + context.iteration * 10, totalTokens: 50 },
          }),
        }),
      },
      { baseline: 'sequential' },
    )

    expect(report.target('concurrent').quality).toMatchObject({ meanScore: 1, passRate: 1 })
    expect(report.target('concurrent').measurements.latency?.mean).toBe(65)
    expect(report.compare('concurrent')).toMatchObject({
      quality: {
        meanScoreDelta: 0,
        passRateDelta: 0,
        outcomes: { wins: 0, ties: 2, losses: 0 },
      },
      measurements: {
        latency: {
          delta: { mean: -40 },
          meanPercentChange: expect.closeTo(-38.095238095238095),
        },
        totalTokens: {
          delta: { mean: 0 },
          meanPercentChange: 0,
        },
      },
    })
  })
})
