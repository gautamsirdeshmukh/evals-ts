import { describe, expect, it } from 'vitest'
import type { EvaluationData } from '../../types/evaluation.js'
import { StateEquals } from './environment-state.js'

describe('StateEquals', () => {
  it('matches_expected_state_by_name', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
      expectedEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('fails_when_state_differs', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 1 } }],
      expectedEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('fails_when_named_state_not_found', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'other_state', state: 'something' }],
      expectedEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('none_actual_environment_state', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: null,
      expectedEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('explicit_value_takes_precedence', () => {
    const evaluator = new StateEquals({ name: 'test_results', value: { exit_code: 0 } })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
      expectedEnvironmentState: [{ name: 'test_results', state: { exit_code: 99 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('explicit_value_without_expected_state', () => {
    const evaluator = new StateEquals({ name: 'test_results', value: 42 })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: 42 }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('non_string_state_values', () => {
    const evaluator = new StateEquals({ name: 'count' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'count', state: 42 }],
      expectedEnvironmentState: [{ name: 'count', state: 42 }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('list_state_values', () => {
    const evaluator = new StateEquals({ name: 'files' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'files', state: ['a.py', 'b.py'] }],
      expectedEnvironmentState: [{ name: 'files', state: ['a.py', 'b.py'] }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('multiple_states_finds_correct_one', () => {
    const evaluator = new StateEquals({ name: 'db_state' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [
        { name: 'test_results', state: { exit_code: 0 } },
        { name: 'db_state', state: { rows: 5 } },
      ],
      expectedEnvironmentState: [{ name: 'db_state', state: { rows: 5 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('reason_on_match', () => {
    const evaluator = new StateEquals({ name: 'test_results', value: { exit_code: 0 } })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('matches')
  })

  it('reason_on_mismatch', () => {
    const evaluator = new StateEquals({ name: 'test_results', value: { exit_code: 0 } })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 1 } }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('does not match')
  })

  it('reason_on_state_not_found', () => {
    const evaluator = new StateEquals({ name: 'missing' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'other', state: 'x' }],
      expectedEnvironmentState: [{ name: 'missing', state: 'x' }],
    }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('not found')
  })

  it('evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new StateEquals({ name: 'test_results', value: { exit_code: 0 } })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    const results = await evaluator.evaluateAsync(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('raises_when_no_expected_environment_state', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'test_results', state: { exit_code: 0 } }],
    }
    expect(() => evaluator.evaluate(data)).toThrow(/no expected value/)
  })

  it('raises_when_name_not_in_expected_environment_state', () => {
    const evaluator = new StateEquals({ name: 'missing_state' })
    const data: EvaluationData = {
      input: 'q',
      actualEnvironmentState: [{ name: 'missing_state', state: 'x' }],
      expectedEnvironmentState: [{ name: 'other_state', state: 'y' }],
    }
    expect(() => evaluator.evaluate(data)).toThrow(/not found in expectedEnvironmentState/)
  })

  it('to_dict', () => {
    const evaluator = new StateEquals({ name: 'test_results', value: { exit_code: 0 } })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('StateEquals')
    expect(d.name).toBe('test_results')
    expect(d.value).toEqual({ exit_code: 0 })
  })

  it('to_dict_no_value', () => {
    const evaluator = new StateEquals({ name: 'test_results' })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('StateEquals')
    expect(d.name).toBe('test_results')
    expect(d).not.toHaveProperty('value')
  })
})
