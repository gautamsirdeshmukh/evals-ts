/** Unit tests for ChaosExperiment. */

import { beforeEach, describe, expect, test } from 'vitest'
import { Case } from '../case.js'
import { Evaluator } from '../evaluators/evaluator.js'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { ChaosCase, type ChaosEffects } from './case.js'
import { currentChaosCase } from './context.js'
import { CorruptValues, Timeout } from './effects.js'
import { ChaosExperiment } from './experiment.js'

/** Simple evaluator that always passes. */
class MockChaosEvaluator extends Evaluator {
  override evaluate(_evaluationCase: EvaluationData): EvaluationOutput[] {
    return [{ score: 1.0, testPass: true, reason: 'Mock pass' }]
  }
}

function makeCases(): Case[] {
  return [new Case({ name: 'case_a', input: 'hello' }), new Case({ name: 'case_b', input: 'world' })]
}

function makeEffectMaps(): Record<string, ChaosEffects> {
  return {
    search_timeout: { toolEffects: { search_tool: [new Timeout()] } },
    db_corrupt: { toolEffects: { db_tool: [new CorruptValues({ corruptRatio: 0.8 })] } },
  }
}

let cases: Case[]
let effectMaps: Record<string, ChaosEffects>
let evaluator: MockChaosEvaluator

beforeEach(() => {
  cases = makeCases()
  effectMaps = makeEffectMaps()
  evaluator = new MockChaosEvaluator()
})

describe('TestChaosExperiment', () => {
  test('test_cases_count_with_baseline', () => {
    const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    // 2 cases × (2 effect maps + 1 baseline) = 6
    expect(experiment.cases.length).toBe(6)
  })

  test('test_cases_count_without_baseline', () => {
    const chaosCases = ChaosCase.expand(cases, effectMaps)
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    // 2 cases × 2 effect maps = 4
    expect(experiment.cases.length).toBe(4)
  })

  test('test_case_names_include_effect_map_key', () => {
    const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    const names = experiment.cases.map((c) => c.name)
    expect(names).toContain('case_a|baseline')
    expect(names).toContain('case_b|baseline')
    expect(names).toContain('case_a|search_timeout')
    expect(names).toContain('case_b|db_corrupt')
  })

  test('test_each_case_has_unique_session_id', () => {
    const chaosCases = ChaosCase.expand(cases, effectMaps)
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    const sessionIds = experiment.cases.map((c) => c.sessionId)
    expect(new Set(sessionIds).size).toBe(sessionIds.length)
  })

  test('test_context_var_set_and_reset', async () => {
    // Verify the active case is set to the correct ChaosCase during task execution and reset after.
    const observedCases: [string | null, string | null | undefined][] = []

    const capturingTask = (evaluationCase: Case): string => {
      const activeCase = currentChaosCase.get()
      observedCases.push([evaluationCase.name, activeCase ? activeCase.name : null])
      return 'output'
    }

    const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    await experiment.runEvaluations(capturingTask)

    // Should have 6 observations (2 cases × 3 conditions)
    expect(observedCases.length).toBe(6)

    // Verify the active case matched the case being executed
    for (const [caseName, activeName] of observedCases) {
      expect(caseName).toBe(activeName)
    }

    // After all runs, the active case should be back to null
    expect(currentChaosCase.get()).toBeNull()
  })

  test('test_context_var_reset_on_task_exception', async () => {
    // Verify the active case is reset even if the task raises.
    const localCases = [new Case({ name: 'failing', input: 'x' })]
    const localEffectMaps: Record<string, ChaosEffects> = { chaos: { toolEffects: { t: [new Timeout()] } } }
    const chaosCases = ChaosCase.expand(localCases, localEffectMaps, { includeNoEffectBaseline: true })

    let callCount = 0

    const failingTask = (_evaluationCase: Case): string => {
      callCount += 1
      if (callCount === 1) {
        throw new Error('Task failed')
      }
      return 'output'
    }

    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })

    // The base Experiment should handle the exception internally.
    // The active case should still be reset.
    try {
      await experiment.runEvaluations(failingTask)
    } catch {
      // ignore
    }

    expect(currentChaosCase.get()).toBeNull()
  })

  test('test_returns_evaluation_reports', async () => {
    // Verify runEvaluations returns reports.
    const task = (_evaluationCase: Case): string => 'output'

    const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })
    const report = await experiment.runEvaluations(task)

    // 2 cases × 3 conditions = 6 scores
    expect(report.scores.length).toBe(6)
  })

  test('test_run_evaluations_rejects_async_task', async () => {
    // Verify runEvaluations rejects async tasks.
    const asyncTask = async (_evaluationCase: Case): Promise<string> => 'output'

    const chaosCases = ChaosCase.expand(cases, effectMaps)
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })

    await expect(experiment.runEvaluations(asyncTask)).rejects.toThrow(/Async task is not supported/)
  })

  test('test_run_evaluations_async_with_async_task', async () => {
    // Verify runEvaluationsAsync works with an actual async task.
    const chaosCases = ChaosCase.expand(cases, effectMaps)
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })

    const asyncTask = async (evaluationCase: Case): Promise<string> => {
      const active = currentChaosCase.get()
      expect(active).toBe(evaluationCase)
      return 'async_output'
    }

    const report = await experiment.runEvaluationsAsync(asyncTask, { maxWorkers: 2 })
    expect(report.scores.length).toBeGreaterThanOrEqual(1)
  })

  test('test_run_evaluations_async_context_var_reset', async () => {
    // Verify the active case is properly reset after async execution.
    const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const experiment = new ChaosExperiment({ cases: chaosCases, evaluators: [evaluator] })

    const observedCases: [string | null, string | null | undefined][] = []

    const asyncCapturingTask = async (evaluationCase: Case): Promise<string> => {
      const activeCase = currentChaosCase.get()
      observedCases.push([evaluationCase.name, activeCase ? activeCase.name : null])
      return 'output'
    }

    await experiment.runEvaluationsAsync(asyncCapturingTask, { maxWorkers: 1 })

    // All observations should have matching case names
    for (const [caseName, activeName] of observedCases) {
      expect(caseName).toBe(activeName)
    }

    // The active case should be reset
    expect(currentChaosCase.get()).toBeNull()
  })
})
