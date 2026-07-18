/** Custom Evaluator subclass for --custom-evaluator tests. */

import { Evaluator } from '../../evaluators/evaluator.js'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'

/** Evaluator that always returns a passing score. Pure stub for CLI tests. */
export class AlwaysPasses extends Evaluator {
  label: string

  constructor(label = 'ok') {
    super()
    this.label = label
  }

  override async evaluateAsync(_data: EvaluationData): Promise<EvaluationOutput[]> {
    return [{ score: 1.0, testPass: true, reason: this.label }]
  }

  override evaluate(_data: EvaluationData): EvaluationOutput[] {
    return [{ score: 1.0, testPass: true, reason: this.label }]
  }
}
