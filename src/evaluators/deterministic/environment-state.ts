import { isDeepStrictEqual } from 'node:util'
import type { EnvironmentState, EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { Evaluator } from '../evaluator.js'

/** Find an EnvironmentState by name in a list of states. */
function findStateByName(states: EnvironmentState[], name: string): EnvironmentState | undefined {
  return states.find((state) => state.name === name)
}

/**
 * Checks if a named environment state matches an expected value.
 *
 * The `name` arg doubles as the state key in `EnvironmentState` and the
 * instance-level evaluator name surfaced through `getName()`, so two
 * `StateEquals({name: "cart"})` / `StateEquals({name: "balance"})` instances
 * are naturally distinguishable in `EvaluationReport.cases`.
 */
export class StateEquals<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly stateName: string
  readonly value: unknown

  constructor(options: { name: string; value?: unknown }) {
    super({ name: options.name })
    this.stateName = options.name
    this.value = options.value
  }

  override evaluate(evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] {
    if (!evaluationCase.actualEnvironmentState?.length) {
      return [
        {
          score: 0,
          testPass: false,
          reason: `state '${this.stateName}' not found: actualEnvironmentState is empty or null`,
        },
      ]
    }

    const actualState = findStateByName(evaluationCase.actualEnvironmentState, this.stateName)
    if (!actualState) {
      return [
        {
          score: 0,
          testPass: false,
          reason: `state '${this.stateName}' not found in actualEnvironmentState`,
        },
      ]
    }

    let expected: unknown
    if (this.value !== undefined && this.value !== null) {
      expected = this.value
    } else if (evaluationCase.expectedEnvironmentState) {
      const expectedState = findStateByName(evaluationCase.expectedEnvironmentState, this.stateName)
      if (!expectedState) {
        throw new TypeError(
          `state '${this.stateName}' not found in expectedEnvironmentState and no explicit value provided`,
        )
      }
      expected = expectedState.state
    } else {
      throw new TypeError(`no expected value for state '${this.stateName}': provide value or expectedEnvironmentState`)
    }

    const match = isDeepStrictEqual(actualState.state, expected)
    return [
      {
        score: match ? 1 : 0,
        testPass: match,
        reason: `state '${this.stateName}' ${match ? 'matches' : 'does not match'} expected value`,
      },
    ]
  }

  override async evaluateAsync(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    return this.evaluate(evaluationCase)
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), ...(this.value !== undefined && { value: this.value }) }
  }
}
