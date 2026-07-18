import type { Agent, AgentResult, InvokeArgs } from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { agentTarget, STANDARD_AGENT_MEASUREMENT_UNITS } from './agent-target.js'
import { Case } from './case.js'

function agentResult(options: {
  output: string
  metrics?: {
    latencyMs: number
    totalTokens: number
    cycleCount: number
  }
  traces?: unknown[]
}): AgentResult {
  return {
    toString: () => options.output,
    ...(options.metrics !== undefined && {
      metrics: {
        accumulatedMetrics: { latencyMs: options.metrics.latencyMs },
        accumulatedUsage: { totalTokens: options.metrics.totalTokens },
        cycleCount: options.metrics.cycleCount,
      },
    }),
    ...(options.traces !== undefined && { traces: options.traces }),
  } as unknown as AgentResult
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('agentTarget', () => {
  test('creates a fresh agent and captures output, traces, and standard metrics', async () => {
    vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(137.5)
    const result = agentResult({
      output: 'agent output',
      metrics: { latencyMs: 21, totalTokens: 42, cycleCount: 3 },
      traces: [{ traceId: 'trace-1' }],
    })
    const invoke = vi.fn(async () => result)
    const createAgent = vi.fn(() => ({ invoke: invoke as Agent['invoke'] }))
    const target = agentTarget(createAgent)
    const controller = new AbortController()
    const evaluationCase = new Case<InvokeArgs, string>({ name: 'agent-case', input: 'hello' })

    const first = await target.run(evaluationCase, { iteration: 0, signal: controller.signal })
    await target.run(evaluationCase, { iteration: 1 })

    expect(STANDARD_AGENT_MEASUREMENT_UNITS).toEqual({
      latency: 'ms',
      modelLatency: 'ms',
      totalTokens: 'tokens',
      cycleCount: 'count',
    })
    expect(createAgent).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenNthCalledWith(1, 'hello', { cancelSignal: controller.signal })
    expect(invoke).toHaveBeenNthCalledWith(2, 'hello', {})
    expect(first).toEqual({
      output: 'agent output',
      trajectory: [{ traceId: 'trace-1' }],
      measurements: {
        latency: 37.5,
        modelLatency: 21,
        totalTokens: 42,
        cycleCount: 3,
      },
    })
  })

  test('keeps optional SDK metrics and traces absent when unavailable', async () => {
    vi.spyOn(performance, 'now').mockReturnValueOnce(5).mockReturnValueOnce(12)
    const invoke = vi.fn(async () => agentResult({ output: 'minimal' }))
    const target = agentTarget(() => ({ invoke: invoke as Agent['invoke'] }))

    const result = await target.run(new Case<InvokeArgs, string>({ name: 'case', input: 'hello' }), {
      iteration: 0,
    })

    expect(result).toEqual({
      output: 'minimal',
      measurements: { latency: 7 },
    })
  })

  test('excludes factory time from invocation latency and propagates errors', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(10).mockReturnValueOnce(15)
    const target = agentTarget(() => {
      expect(now).not.toHaveBeenCalled()
      return {
        invoke: vi.fn(async () => {
          throw new Error('invoke failed')
        }) as Agent['invoke'],
      }
    })

    await expect(
      target.run(new Case<InvokeArgs, string>({ name: 'case', input: 'hello' }), { iteration: 0 }),
    ).rejects.toThrow('invoke failed')
    expect(now).toHaveBeenCalledTimes(1)
  })
})
