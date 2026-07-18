import { isDeepStrictEqual } from 'node:util'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { Evaluator } from '../evaluator.js'

/** Checks if actualOutput equals an expected value. */
export class Equals<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly value: unknown

  constructor(options: { value?: unknown; name?: string } = {}) {
    super({ name: options.name })
    this.value = options.value
  }

  override evaluate(evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] {
    const expected = this.value ?? evaluationCase.expectedOutput
    const match = isDeepStrictEqual(evaluationCase.actualOutput, expected)
    return [
      {
        score: match ? 1 : 0,
        testPass: match,
        reason: `actualOutput ${match ? 'matches' : 'does not match'} expected value`,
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

/** Checks if actualOutput contains a substring. */
export class Contains<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly value: string
  readonly caseSensitive: boolean

  constructor(options: { value: string; caseSensitive?: boolean; name?: string }) {
    super({ name: options.name })
    this.value = options.value
    this.caseSensitive = options.caseSensitive ?? true
  }

  override evaluate(evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] {
    const actual = String(evaluationCase.actualOutput)
    const found = this.caseSensitive
      ? actual.includes(this.value)
      : actual.toLowerCase().includes(this.value.toLowerCase())
    return [
      {
        score: found ? 1 : 0,
        testPass: found,
        reason: `actualOutput ${found ? 'contains' : 'does not contain'} '${this.value}'`,
      },
    ]
  }

  override async evaluateAsync(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    return this.evaluate(evaluationCase)
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      value: this.value,
      ...(this.caseSensitive !== true && { case_sensitive: false }),
    }
  }
}

/** Checks if actualOutput starts with a prefix. */
export class StartsWith<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly value: string
  readonly caseSensitive: boolean

  constructor(options: { value: string; caseSensitive?: boolean; name?: string }) {
    super({ name: options.name })
    this.value = options.value
    this.caseSensitive = options.caseSensitive ?? true
  }

  override evaluate(evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] {
    const actual = String(evaluationCase.actualOutput)
    const found = this.caseSensitive
      ? actual.startsWith(this.value)
      : actual.toLowerCase().startsWith(this.value.toLowerCase())
    return [
      {
        score: found ? 1 : 0,
        testPass: found,
        reason: `actualOutput ${found ? 'starts with' : 'does not start with'} '${this.value}'`,
      },
    ]
  }

  override async evaluateAsync(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    return this.evaluate(evaluationCase)
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      value: this.value,
      ...(this.caseSensitive !== true && { case_sensitive: false }),
    }
  }
}
