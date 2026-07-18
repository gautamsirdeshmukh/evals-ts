import { describe, expect, it } from 'vitest'
import type { EvaluationData } from '../../types/evaluation.js'
import { Contains, Equals, StartsWith } from './output.js'

describe('Equals', () => {
  it('matches_expected_output', () => {
    const evaluator = new Equals()
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris', expectedOutput: 'Paris' }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('fails_when_actual_differs_from_expected', () => {
    const evaluator = new Equals()
    const data: EvaluationData = { input: 'q', actualOutput: 'London', expectedOutput: 'Paris' }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('matches_explicit_value', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('explicit_value_takes_precedence_over_expected_output', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris', expectedOutput: 'London' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('none_actual_output_does_not_match_string', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: null }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('none_matches_none', () => {
    const evaluator = new Equals()
    const data: EvaluationData = { input: 'q', actualOutput: null, expectedOutput: null }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('non_string_types', () => {
    const evaluator = new Equals({ value: 42 })
    const data: EvaluationData = { input: 'q', actualOutput: 42 }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('reason_on_match', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('matches')
  })

  it('reason_on_mismatch', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'London' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('does not match')
  })

  it('evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new Equals({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris' }
    const results = await evaluator.evaluateAsync(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('to_dict', () => {
    const evaluator = new Equals({ value: 'Paris' })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('Equals')
    expect(d.value).toBe('Paris')
  })

  it('to_dict_no_value', () => {
    const evaluator = new Equals()
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('Equals')
    expect(d).not.toHaveProperty('value')
  })
})

describe('Contains', () => {
  it('substring_found', () => {
    const evaluator = new Contains({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'The capital is Paris' }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('substring_not_found', () => {
    const evaluator = new Contains({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'The capital is London' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('case_sensitive_by_default', () => {
    const evaluator = new Contains({ value: 'paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris is the capital' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(false)
  })

  it('case_insensitive', () => {
    const evaluator = new Contains({ value: 'paris', caseSensitive: false })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris is the capital' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('empty_string_always_found', () => {
    const evaluator = new Contains({ value: '' })
    const data: EvaluationData = { input: 'q', actualOutput: 'anything' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('non_string_actual_output_coerced', () => {
    const evaluator = new Contains({ value: '42' })
    const data: EvaluationData = { input: 'q', actualOutput: 42 }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('none_actual_output_coerced', () => {
    // Python str(None) == "None"; String(null) == "null" in JS.
    const evaluator = new Contains({ value: 'null' })
    const data: EvaluationData = { input: 'q', actualOutput: null }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('reason_on_found', () => {
    const evaluator = new Contains({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('contains')
  })

  it('reason_on_not_found', () => {
    const evaluator = new Contains({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'London' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('does not contain')
  })

  it('evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new Contains({ value: 'Paris' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris is great' }
    const results = await evaluator.evaluateAsync(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('to_dict', () => {
    const evaluator = new Contains({ value: 'Paris', caseSensitive: false })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('Contains')
    expect(d.value).toBe('Paris')
    expect(d.case_sensitive).toBe(false)
  })

  it('to_dict_default_case_sensitive', () => {
    const evaluator = new Contains({ value: 'Paris' })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('Contains')
    expect(d).not.toHaveProperty('case_sensitive')
  })
})

describe('StartsWith', () => {
  it('prefix_matches', () => {
    const evaluator = new StartsWith({ value: 'The capital' })
    const data: EvaluationData = { input: 'q', actualOutput: 'The capital is Paris' }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('prefix_does_not_match', () => {
    const evaluator = new StartsWith({ value: 'The capital' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Paris is the capital' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('case_sensitive_by_default', () => {
    const evaluator = new StartsWith({ value: 'the capital' })
    const data: EvaluationData = { input: 'q', actualOutput: 'The capital is Paris' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(false)
  })

  it('case_insensitive', () => {
    const evaluator = new StartsWith({ value: 'the capital', caseSensitive: false })
    const data: EvaluationData = { input: 'q', actualOutput: 'The Capital Is Paris' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('non_string_actual_output_coerced', () => {
    const evaluator = new StartsWith({ value: '42' })
    const data: EvaluationData = { input: 'q', actualOutput: 4200 }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('reason_on_match', () => {
    const evaluator = new StartsWith({ value: 'Hello' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Hello world' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('starts with')
  })

  it('reason_on_mismatch', () => {
    const evaluator = new StartsWith({ value: 'Hello' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Goodbye world' }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('does not start with')
  })

  it('evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new StartsWith({ value: 'Hello' })
    const data: EvaluationData = { input: 'q', actualOutput: 'Hello world' }
    const results = await evaluator.evaluateAsync(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('to_dict', () => {
    const evaluator = new StartsWith({ value: 'Hello', caseSensitive: false })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('StartsWith')
    expect(d.value).toBe('Hello')
    expect(d.case_sensitive).toBe(false)
  })
})
