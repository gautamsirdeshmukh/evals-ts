import type { Agent, InvokeArgs } from '@strands-agents/sdk'
import type { BenchmarkTarget } from './benchmark.js'

/** Standard measurements collected by {@link agentTarget}. */
export const STANDARD_AGENT_MEASUREMENT_UNITS = {
  latency: 'ms',
  modelLatency: 'ms',
  totalTokens: 'tokens',
  cycleCount: 'count',
} as const

export type StandardAgentMeasurementUnits = typeof STANDARD_AGENT_MEASUREMENT_UNITS

/**
 * Create a benchmark target that invokes a fresh Strands agent for every trial.
 *
 * End-to-end latency covers only `agent.invoke`; construction time and
 * evaluation time are excluded.
 */
export function agentTarget(
  createAgent: () => Pick<Agent, 'invoke'>,
): BenchmarkTarget<InvokeArgs, string, StandardAgentMeasurementUnits> {
  return {
    measurementUnits: STANDARD_AGENT_MEASUREMENT_UNITS,
    async run(evaluationCase, context) {
      const agent = createAgent()
      const startedAt = performance.now()
      const result = await agent.invoke(evaluationCase.input, {
        ...(context.signal !== undefined && { cancelSignal: context.signal }),
      })
      const latency = performance.now() - startedAt
      const measurements = {
        latency,
        ...(result.metrics !== undefined && {
          modelLatency: result.metrics.accumulatedMetrics.latencyMs,
          totalTokens: result.metrics.accumulatedUsage.totalTokens,
          cycleCount: result.metrics.cycleCount,
        }),
      }
      return {
        output: result.toString(),
        ...(result.traces !== undefined && { trajectory: result.traces }),
        measurements,
      }
    },
  }
}
