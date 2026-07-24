import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { Case } from '../../case.js'
import { EvaluationReport } from '../../types/evaluation-report.js'
import {
  COMPARISON_METRIC_NAMES,
  ComparisonReport,
  summarizeDistribution,
  type ComparisonRun,
  type ComparisonRunMetrics,
} from './report.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

test('summarizes distributions with interpolated percentiles and population deviation', () => {
  const summary = summarizeDistribution([1, 2, 3, 4])

  expect(summary).toEqual({
    count: 4,
    mean: 2.5,
    median: 2.5,
    p95: 3.8499999999999996,
    min: 1,
    max: 4,
    standardDeviation: Math.sqrt(1.25),
  })
  expect(summarizeDistribution([]).mean).toBeNull()
})

test('derives agent summaries and paired candidate-minus-baseline deltas', () => {
  const report = makeReport([
    run('baseline', 0, 100, 1000, 0.8, true),
    run('candidate', 0, 80, 900, 0.9, true),
    run('baseline', 1, 120, 1100, 0.6, false),
    run('candidate', 1, 90, 1000, 0.8, true),
  ])

  expect(report.agents.candidate.metrics.totalDurationMs.mean).toBe(85)
  expect(report.agents.candidate.metrics.totalDurationMs.p95).toBe(89.5)
  expect(report.agents.candidate.scores.Quality!.mean).toBeCloseTo(0.85)
  expect(report.agents.candidate.scores.Quality!.passRate).toBe(1)
  expect(report.deltas.candidate!.metrics.totalDurationMs.mean).toBe(-25)
  expect(report.deltas.candidate!.metrics.totalTokens.mean).toBe(-100)
  expect(report.deltas.candidate!.scores.Quality!.mean).toBeCloseTo(0.15)
  expect(report.deltas.baseline).toBeUndefined()
})

test('round-trips raw runs and underlying evaluation reports', async () => {
  const report = makeReport([run('baseline', 0, 100, 1000, 0.8, true), run('candidate', 0, 80, 900, 0.9, true)])
  const directory = await mkdtemp(join(tmpdir(), 'comparison-report-'))
  temporaryDirectories.push(directory)
  const path = await report.toFile(join(directory, 'report'))

  const loaded = await ComparisonReport.fromFile(path)

  expect(loaded.baseline).toBe('baseline')
  expect(loaded.runs).toHaveLength(2)
  expect(loaded.runs[1]!.metrics.totalDurationMs).toBe(80)
  expect(loaded.agents.candidate!.scores.Quality!.mean).toBe(0.9)
  expect(loaded.evaluationReport.cases[0]!.evaluator).toBe('Quality')
})

function makeReport(
  runs: ComparisonRun<{ answer: string }, 'baseline' | 'candidate'>[],
): ComparisonReport<string, { answer: string }, 'baseline' | 'candidate'> {
  return new ComparisonReport({
    case: new Case({ name: 'comparison', input: 'prompt' }),
    baseline: 'baseline',
    trials: runs.length / 2,
    concurrency: 1,
    agentNames: ['baseline', 'candidate'],
    evaluatorNames: ['Quality'],
    runs,
    evaluationReport: new EvaluationReport({
      overallScore: 0.8,
      scores: [0.8],
      cases: [{ name: 'comparison', evaluator: 'Quality' }],
      testPasses: [true],
      reasons: ['good'],
    }),
  })
}

function run(
  agent: 'baseline' | 'candidate',
  trial: number,
  duration: number,
  tokens: number,
  score: number,
  testPass: boolean,
): ComparisonRun<{ answer: string }, 'baseline' | 'candidate'> {
  const metrics = Object.fromEntries(COMPARISON_METRIC_NAMES.map((name) => [name, 0])) as ComparisonRunMetrics
  metrics.totalDurationMs = duration
  metrics.totalTokens = tokens
  return {
    agent,
    trial,
    sessionId: `${agent}-${trial}`,
    status: 'completed',
    output: { answer: agent },
    textOutput: agent,
    failure: null,
    evaluations: [
      {
        evaluator: 'Quality',
        status: 'completed',
        score,
        testPass,
        reason: 'scored',
        outputs: [],
      },
    ],
    metrics,
    toolMetrics: {},
    toolCalls: [],
    toolTraceCoverage: 1,
    traces: [],
    session: null,
  }
}
