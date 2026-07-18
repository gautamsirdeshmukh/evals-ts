import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BenchmarkTrial } from './benchmark-report.js'
import { BenchmarkReport } from './benchmark-report.js'
import { Case } from '../case.js'

const units = {
  latency: 'ms',
  totalTokens: 'tokens',
} as const

type Units = typeof units
type TargetName = 'baseline' | 'candidate'
type Trial = BenchmarkTrial<string, Units, TargetName>

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

function evaluation(score: number, testPass: boolean) {
  return {
    evaluator: 'Quality',
    score,
    testPass,
    reason: testPass ? 'passed' : 'failed',
    outputs: [{ score, testPass, reason: testPass ? 'passed' : 'failed' }],
  }
}

function trial(
  target: TargetName,
  caseName: string,
  iteration: number,
  score: number,
  measurements: Partial<Record<keyof Units, number>>,
): Trial {
  return {
    target,
    caseName,
    iteration,
    sessionId: `${target}-${caseName}-${iteration}`,
    status: 'completed',
    evaluations: [evaluation(score, score >= 1)],
    result: {
      output: `${target}-${caseName}`,
      measurements,
    },
  }
}

function createReport(
  options: {
    baseline?: TargetName
    trials?: Trial[]
  } = {},
): BenchmarkReport<string, string, Units, TargetName> {
  return new BenchmarkReport({
    name: 'report-test',
    ...(options.baseline !== undefined && { baseline: options.baseline }),
    iterations: 1,
    warmupIterations: 0,
    concurrency: 1,
    measurementUnits: units,
    cases: [
      new Case({ name: 'case-a', input: 'a', expectedOutput: 'a' }),
      new Case({ name: 'case-b', input: 'b', expectedOutput: 'b' }),
    ],
    trials: options.trials ?? [
      trial('baseline', 'case-a', 0, 1, { latency: 100, totalTokens: 10 }),
      trial('candidate', 'case-a', 0, 1, { latency: 80, totalTokens: 12 }),
      trial('baseline', 'case-b', 0, 0, { latency: 200, totalTokens: 20 }),
      trial('candidate', 'case-b', 0, 1, { latency: 160, totalTokens: 18 }),
    ],
  })
}

describe('BenchmarkReport summaries', () => {
  test('derives quality and measurement distributions for a target', () => {
    const report = createReport({ baseline: 'baseline' })
    const baseline = report.target('baseline')

    expect(baseline.quality).toEqual({
      meanScore: 0.5,
      passRate: 0.5,
      evaluators: {
        Quality: { meanScore: 0.5, passRate: 0.5 },
      },
    })
    expect(baseline.measurements.latency).toEqual({
      count: 2,
      min: 100,
      mean: 150,
      p50: 150,
      p95: 195,
      max: 200,
    })
    expect(baseline.measurements.totalTokens?.mean).toBe(15)
    expect(() => report.target('missing' as TargetName)).toThrow('Unknown benchmark target')
  })

  test('compares paired trials using candidate-minus-baseline deltas', () => {
    const comparison = createReport({ baseline: 'baseline' }).compare('candidate')

    expect(comparison).toEqual({
      baseline: 'baseline',
      candidate: 'candidate',
      quality: {
        meanScoreDelta: 0.5,
        passRateDelta: 0.5,
        outcomes: { wins: 1, ties: 1, losses: 0 },
        evaluators: {
          Quality: {
            meanScoreDelta: 0.5,
            passRateDelta: 0.5,
            outcomes: { wins: 1, ties: 1, losses: 0 },
          },
        },
      },
      measurements: {
        latency: {
          delta: {
            count: 2,
            min: -40,
            mean: -30,
            p50: -30,
            p95: -21,
            max: -20,
          },
          meanPercentChange: -20,
        },
        totalTokens: {
          delta: {
            count: 2,
            min: -2,
            mean: 0,
            p50: 0,
            p95: 1.7999999999999998,
            max: 2,
          },
          meanPercentChange: 0,
        },
      },
    })
  })

  test('uses only pairs containing the measurement and ignores unmatched trials', () => {
    const report = createReport({
      baseline: 'baseline',
      trials: [
        trial('baseline', 'case-a', 0, 1, { latency: 100, totalTokens: 10 }),
        trial('candidate', 'case-a', 0, 1, { latency: 80, totalTokens: 12 }),
        trial('baseline', 'case-b', 0, 1, { latency: 200, totalTokens: 20 }),
        trial('candidate', 'case-b', 0, 1, { latency: 160 }),
        trial('candidate', 'case-a', 1, 1, { latency: 1, totalTokens: 1 }),
      ],
    })

    expect(report.compare('candidate').measurements.totalTokens).toEqual({
      delta: { count: 1, min: 2, mean: 2, p50: 2, p95: 2, max: 2 },
      meanPercentChange: 20,
    })
    expect(report.compare('candidate').measurements.latency?.delta.count).toBe(2)
  })

  test('returns null percent change when the paired baseline mean is zero', () => {
    const report = createReport({
      baseline: 'baseline',
      trials: [trial('baseline', 'case-a', 0, 1, { latency: 0 }), trial('candidate', 'case-a', 0, 1, { latency: 5 })],
    })

    expect(report.compare('candidate').measurements.latency?.meanPercentChange).toBeNull()
  })

  test('omits unavailable summaries from failed or unevaluated trials', () => {
    const failed: Trial = {
      target: 'candidate',
      caseName: 'case-a',
      iteration: 0,
      sessionId: 'failed',
      status: 'failed',
      error: 'boom',
      evaluations: [],
    }
    const report = createReport({ trials: [failed] })

    expect(report.target('candidate')).toEqual({
      trials: [failed],
      measurements: {},
    })
  })

  test('supports explicit baselines and validates invalid comparisons', () => {
    const report = createReport()

    expect(report.compare('baseline', { against: 'candidate' })).toMatchObject({
      baseline: 'candidate',
      candidate: 'baseline',
    })
    expect(() => report.compare('candidate')).toThrow('No baseline target is configured')
    expect(() => createReport({ baseline: 'baseline' }).compare('baseline')).toThrow(
      'Candidate and baseline targets must be different',
    )
  })
})

describe('BenchmarkReport persistence and display', () => {
  test('serializes snake_case wire data and round-trips rich trial results', () => {
    const richTrial: Trial = {
      target: 'candidate',
      caseName: 'case-a',
      iteration: 0,
      sessionId: 'session-1',
      status: 'completed',
      evaluations: [evaluation(1, true)],
      result: {
        output: 'done',
        trajectory: [{ tool: 'weather' }],
        interactions: [{ nodeName: 'agent', dependencies: ['weather'], messages: ['done'] }],
        environmentState: [{ name: 'cache', state: { hit: true } }],
        measurements: { latency: 12 },
      },
    }
    const failedTrial: Trial = {
      target: 'baseline',
      caseName: 'case-a',
      iteration: 0,
      sessionId: 'session-2',
      status: 'failed',
      error: 'failed',
      evaluations: [],
    }
    const report = createReport({ baseline: 'baseline', trials: [richTrial, failedTrial] })
    const json = report.toJSON()

    expect(json).toMatchObject({
      name: 'report-test',
      baseline: 'baseline',
      iterations: 1,
      warmup_iterations: 0,
      concurrency: 1,
      measurement_units: units,
      trials: [
        {
          target: 'candidate',
          case_name: 'case-a',
          session_id: 'session-1',
          status: 'completed',
          evaluations: [{ test_pass: true, outputs: [{ test_pass: true }] }],
          result: {
            interactions: [{ node_name: 'agent', dependencies: ['weather'], messages: ['done'] }],
            environment_state: [{ name: 'cache', state: { hit: true } }],
          },
        },
        {
          target: 'baseline',
          case_name: 'case-a',
          session_id: 'session-2',
          status: 'failed',
          error: 'failed',
        },
      ],
    })

    const restored = BenchmarkReport.fromJSON<string, string>(JSON.parse(JSON.stringify(report)))
    expect(restored.toJSON()).toEqual(json)
    expect(restored.trials[0]).toMatchObject({
      status: 'completed',
      result: {
        interactions: [{ nodeName: 'agent', dependencies: ['weather'], messages: ['done'] }],
        environmentState: [{ name: 'cache', state: { hit: true } }],
      },
    })
  })

  test('writes and reads JSON files and validates extensions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'benchmark-report-'))
    temporaryDirectories.push(directory)
    const report = createReport({ baseline: 'baseline' })

    const path = await report.toFile(join(directory, 'result'))
    expect(path).toBe(join(directory, 'result.json'))
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(report.toJSON())
    expect((await BenchmarkReport.fromFile(path)).toJSON()).toEqual(report.toJSON())
    await expect(report.toFile(join(directory, 'result.txt'))).rejects.toThrow('Only .json format is supported')
    await expect(BenchmarkReport.fromFile(join(directory, 'result.txt'))).rejects.toThrow(
      'Only .json format is supported',
    )
  })

  test('displays target summaries and baseline comparisons', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const table = vi.spyOn(console, 'table').mockImplementation(() => undefined)

    createReport({ baseline: 'baseline' }).display()

    expect(log).toHaveBeenCalledWith('Benchmark: report-test')
    expect(log).toHaveBeenCalledWith('Baseline: baseline')
    expect(log).toHaveBeenCalledWith('candidate vs baseline')
    expect(table).toHaveBeenCalledTimes(2)
    expect(table.mock.calls[0]![0]).toEqual([
      {
        target: 'baseline',
        quality: '0.500',
        passRate: '50.0%',
        latency: '150 ms (p95 195)',
        totalTokens: '15 tokens (p95 19.50)',
      },
      {
        target: 'candidate',
        quality: '1.000',
        passRate: '100.0%',
        latency: '120 ms (p95 156)',
        totalTokens: '15 tokens (p95 17.70)',
      },
    ])
  })
})
