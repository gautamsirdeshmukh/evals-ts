import type { Agent, InvokeOptions } from '@strands-agents/sdk'
import { describe, expect, expectTypeOf, test } from 'vitest'
import { z } from 'zod'
import { Case } from '../../case.js'
import { Evaluator } from '../../evaluators/evaluator.js'
import { ToolCalled } from '../../evaluators/deterministic/trajectory.js'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import {
  ComparisonExperiment,
  type ComparisonAgent,
  type ComparisonAgentMetrics,
  type ComparisonAgentResult,
} from './experiment.js'
import type { ComparisonAgentTrace } from './trace.js'

const Output = z.object({ answer: z.string() })

class FixedScore extends Evaluator<string | readonly string[], z.output<typeof Output>> {
  override evaluate(): EvaluationOutput[] {
    return [{ score: 0.75, testPass: true, reason: 'good' }]
  }
}

class BrokenEvaluator extends Evaluator<string, z.output<typeof Output>> {
  override evaluate(_evaluationCase: EvaluationData<string, z.output<typeof Output>>): EvaluationOutput[] {
    throw new Error('judge unavailable')
  }
}

function metrics(overrides: Partial<ComparisonAgentMetrics> = {}): ComparisonAgentMetrics {
  return {
    cycleCount: 2,
    accumulatedUsage: { totalTokens: 120 },
    accumulatedMetrics: { latencyMs: 40 },
    toolMetrics: {},
    totalDuration: 50,
    ...overrides,
  }
}

function agent(invoke: (input: string, options?: InvokeOptions) => Promise<ComparisonAgentResult>): ComparisonAgent {
  return { invoke }
}

function successfulAgent(answer: string, resultMetrics = metrics()): ComparisonAgent {
  return agent(async () => ({
    structuredOutput: { answer },
    metrics: resultMetrics,
    toString: () => JSON.stringify({ answer }),
  }))
}

describe('ComparisonExperiment', () => {
  test('accepts standard SDK agents structurally', () => {
    expectTypeOf<Agent>().toMatchTypeOf<ComparisonAgent>()
  })

  test('uses fresh factories, fresh sessions, balanced ordering, and final-turn schemas', async () => {
    const constructed: string[] = []
    const invocations: Record<'alpha' | 'beta', { input: string; schema: unknown }[]> = {
      alpha: [],
      beta: [],
    }
    const create = (name: 'alpha' | 'beta') => (): ComparisonAgent => {
      constructed.push(name)
      return agent(async (input, options) => {
        invocations[name].push({ input, schema: options?.structuredOutputSchema })
        return {
          structuredOutput: { answer: `${name}-${input}` },
          metrics: metrics(),
          toString: () => `${name}-${input}`,
        }
      })
    }
    const comparison = new ComparisonExperiment({
      case: new Case({ name: 'multi-turn', input: ['remember this', 'answer now'] as const }),
      agents: { alpha: create('alpha'), beta: create('beta') },
      baseline: 'alpha',
      trials: 3,
      outputSchema: Output,
      evaluators: [new FixedScore()],
    })

    const report = await comparison.run()

    expect(constructed).toEqual(['alpha', 'beta', 'beta', 'alpha', 'alpha', 'beta'])
    expect(invocations.alpha).toHaveLength(6)
    expect(invocations.alpha[0]).toEqual({ input: 'remember this', schema: undefined })
    expect(invocations.alpha[1]!.schema).toBe(Output)
    expect(new Set(report.runs.map((run) => run.sessionId))).toHaveLength(6)
    expect(report.agents.beta.runs).toHaveLength(3)
    expect(report.agents.beta.runs[0]!.output).toEqual({ answer: 'beta-answer now' })
    expect(report.agents.beta.scores.FixedScore!.mean).toBe(0.75)
    expect(report.evaluationReport.cases).toHaveLength(6)
  })

  test('requires factories for repeated independent trials', () => {
    expect(
      () =>
        new ComparisonExperiment({
          case: new Case({ input: 'hello' }),
          agents: { alpha: successfulAgent('a'), beta: successfulAgent('b') },
          baseline: 'alpha',
          trials: 2,
          outputSchema: Output,
        }),
    ).toThrow(/must be a factory/)
  })

  test('keeps invocation, schema, and evaluator failures distinct', async () => {
    const comparison = new ComparisonExperiment({
      case: new Case({ input: 'hello' }),
      agents: {
        baseline: () => successfulAgent('ok'),
        invocation: () =>
          agent(async () => {
            throw new Error('provider down')
          }),
        schema: () =>
          agent(async () => ({
            structuredOutput: { wrong: true },
            metrics: metrics(),
          })),
        evaluator: () => successfulAgent('judge me'),
      },
      baseline: 'baseline',
      outputSchema: Output,
      evaluators: [new BrokenEvaluator()],
    })

    const report = await comparison.run()

    expect(report.agents.invocation.runs[0]!.failure).toMatchObject({
      kind: 'invocation',
      message: 'provider down',
    })
    expect(report.agents.schema.runs[0]!.failure?.kind).toBe('schema')
    expect(report.agents.evaluator.runs[0]!.status).toBe('completed')
    expect(report.agents.evaluator.runs[0]!.evaluations[0]).toMatchObject({
      status: 'failed',
      score: null,
      testPass: false,
    })
    expect(report.agents.evaluator.scores.BrokenEvaluator!.errorRate).toBe(1)
  })

  test('normalizes local traces for tool evaluators and computes overlap', async () => {
    const traces = toolTraces()
    const toolMetrics = {
      weather: { callCount: 1, successCount: 1, errorCount: 0, totalTime: 30 },
      flights: { callCount: 1, successCount: 1, errorCount: 0, totalTime: 30 },
    }
    const makeAgent = (answer: string) =>
      agent(async () => ({
        structuredOutput: { answer },
        traces,
        metrics: metrics({ toolMetrics }),
      }))
    const comparison = new ComparisonExperiment({
      case: new Case({ input: 'plan a trip' }),
      agents: { sequential: () => makeAgent('one'), concurrent: () => makeAgent('two') },
      baseline: 'sequential',
      outputSchema: Output,
      evaluators: [new ToolCalled({ toolName: 'weather' })],
    })

    const report = await comparison.run()
    const run = report.agents.concurrent.runs[0]!

    expect(run.evaluations[0]).toMatchObject({ evaluator: 'ToolCalled', score: 1, testPass: true })
    expect(run.metrics.toolCallCount).toBe(2)
    expect(run.metrics.totalToolDurationMs).toBe(60)
    expect(run.metrics.toolWallClockMs).toBe(40)
    expect(run.metrics.toolOverlapMs).toBe(20)
    expect(run.metrics.maxToolConcurrency).toBe(2)
    expect(run.toolTraceCoverage).toBe(1)
    expect(run.session?.traces[0]!.spans).toHaveLength(3)
    expect(report.agents.concurrent.tools.weather!.callCount.mean).toBe(1)
  })

  test('accepts schemas whose valid output is null', async () => {
    const NullOutput = z.null()
    const nullAgent = agent(async () => ({ structuredOutput: null, metrics: metrics() }))
    const comparison = new ComparisonExperiment({
      case: new Case({ input: 'return null' }),
      agents: { one: nullAgent, two: agent(async () => ({ structuredOutput: null, metrics: metrics() })) },
      baseline: 'one',
      outputSchema: NullOutput,
    })

    const report = await comparison.run()

    expect(report.runs.every((run) => run.status === 'completed')).toBe(true)
    expect(report.runs[0]!.output).toBeNull()
  })
})

function toolTraces(): ComparisonAgentTrace[] {
  const weather: ComparisonAgentTrace = {
    id: 'weather-span',
    name: 'Tool: weather',
    parentId: 'cycle',
    startTime: 100,
    endTime: 130,
    duration: 30,
    children: [],
    metadata: { toolName: 'weather', toolUseId: 'weather-call' },
    message: null,
  }
  const flights: ComparisonAgentTrace = {
    id: 'flights-span',
    name: 'Tool: flights',
    parentId: 'cycle',
    startTime: 110,
    endTime: 140,
    duration: 30,
    children: [],
    metadata: { toolName: 'flights', toolUseId: 'flights-call' },
    message: null,
  }
  return [
    {
      id: 'cycle',
      name: 'Cycle 1',
      parentId: null,
      startTime: 90,
      endTime: 150,
      duration: 60,
      children: [weather, flights],
      metadata: { cycleId: 'cycle-1' },
      message: null,
    },
  ]
}
