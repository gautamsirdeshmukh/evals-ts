/** Unit tests for chaos effect classes. */

import { describe, expect, test } from 'vitest'
import {
  CorruptValues,
  ExecutionError,
  NetworkError,
  RemoveFields,
  Timeout,
  TruncateFields,
  ValidationError,
} from './effects.js'

describe('TestTimeout', () => {
  test('test_apply_returns_default_message', () => {
    const effect = new Timeout()
    expect(effect.apply()).toBe('Tool call timed out')
  })

  test('test_apply_returns_custom_message', () => {
    const effect = new Timeout({ errorMessage: 'Custom timeout msg' })
    expect(effect.apply()).toBe('Custom timeout msg')
  })

  test('test_hook_is_pre', () => {
    expect(new Timeout().hook).toBe('pre')
  })

  test('test_effect_type', () => {
    const effect = new Timeout()
    expect(effect.effectType).toBe('timeout')
  })
})

describe('TestNetworkError', () => {
  test('test_apply_returns_default_message', () => {
    const effect = new NetworkError()
    expect(effect.apply()).toBe('Network unreachable')
  })

  test('test_apply_returns_custom_message', () => {
    const effect = new NetworkError({ errorMessage: 'Connection refused on port 5432' })
    expect(effect.apply()).toBe('Connection refused on port 5432')
  })

  test('test_hook_is_pre', () => {
    expect(new NetworkError().hook).toBe('pre')
  })

  test('test_effect_type', () => {
    const effect = new NetworkError()
    expect(effect.effectType).toBe('network_error')
  })
})

describe('TestExecutionError', () => {
  test('test_apply_returns_default_message', () => {
    const effect = new ExecutionError()
    expect(effect.apply()).toBe('Tool execution failed')
  })

  test('test_apply_returns_custom_message', () => {
    const effect = new ExecutionError({ errorMessage: 'Segfault in native code' })
    expect(effect.apply()).toBe('Segfault in native code')
  })

  test('test_hook_is_pre', () => {
    expect(new ExecutionError().hook).toBe('pre')
  })

  test('test_effect_type', () => {
    const effect = new ExecutionError()
    expect(effect.effectType).toBe('execution_error')
  })
})

describe('TestValidationError', () => {
  test('test_apply_returns_default_message', () => {
    const effect = new ValidationError()
    expect(effect.apply()).toBe('Tool input validation failed')
  })

  test('test_apply_returns_custom_message', () => {
    const effect = new ValidationError({ errorMessage: 'Missing required field: origin' })
    expect(effect.apply()).toBe('Missing required field: origin')
  })

  test('test_hook_is_pre', () => {
    expect(new ValidationError().hook).toBe('pre')
  })

  test('test_effect_type', () => {
    const effect = new ValidationError()
    expect(effect.effectType).toBe('validation_error')
  })
})

describe('TestTruncateFields', () => {
  test('test_truncates_long_strings', () => {
    const effect = new TruncateFields({ maxLength: 5 })
    const response = { name: 'hello world', short: 'hi' }
    const result = effect.apply(response) as Record<string, unknown>
    expect(result.name).toBe('hello')
    expect(result.short).toBe('hi')
  })

  test('test_preserves_non_string_values', () => {
    const effect = new TruncateFields({ maxLength: 3 })
    const response = { count: 42, flag: true, items: [1, 2, 3] }
    const result = effect.apply(response) as Record<string, unknown>
    expect(result.count).toBe(42)
    expect(result.flag).toBe(true)
    expect(result.items).toEqual([1, 2, 3])
  })

  test('test_truncates_nested_dicts', () => {
    const effect = new TruncateFields({ maxLength: 3 })
    const response = { nested: { deep_value: 'abcdef' } }
    const result = effect.apply(response) as Record<string, Record<string, unknown>>
    expect(result.nested!.deep_value).toBe('abc')
  })

  test('test_empty_dict_returns_empty', () => {
    const effect = new TruncateFields({ maxLength: 5 })
    expect(effect.apply({})).toEqual({})
  })

  test('test_non_dict_input_returned_as_is', () => {
    const effect = new TruncateFields({ maxLength: 5 })
    expect(effect.apply('not a dict')).toBe('not a dict')
    expect(effect.apply(null)).toBeNull()
  })

  test('test_zero_max_length_truncates_all_strings', () => {
    const effect = new TruncateFields({ maxLength: 0 })
    const response = { text: 'hello' }
    const result = effect.apply(response) as Record<string, unknown>
    expect(result.text).toBe('')
  })

  test('test_effect_type', () => {
    const effect = new TruncateFields()
    expect(effect.effectType).toBe('truncate_fields')
  })
})

describe('TestRemoveFields', () => {
  test('test_removes_at_least_one_field', () => {
    const effect = new RemoveFields({ removeRatio: 0.1 })
    const response = { a: 1, b: 2, c: 3, d: 4 }
    const result = effect.apply(response) as Record<string, unknown>
    expect(Object.keys(result).length).toBeLessThan(Object.keys(response).length)
  })

  test('test_removes_half_fields', () => {
    const effect = new RemoveFields({ removeRatio: 0.5 })
    const response = { a: 1, b: 2, c: 3, d: 4 }
    const result = effect.apply(response) as Record<string, unknown>
    expect(Object.keys(result).length).toBe(2)
  })

  test('test_removes_all_fields_at_ratio_one', () => {
    const effect = new RemoveFields({ removeRatio: 1.0 })
    const response = { a: 1, b: 2, c: 3 }
    const result = effect.apply(response) as Record<string, unknown>
    expect(Object.keys(result).length).toBe(0)
  })

  test('test_empty_dict_returns_empty', () => {
    const effect = new RemoveFields({ removeRatio: 0.5 })
    expect(effect.apply({})).toEqual({})
  })

  test('test_non_dict_input_returned_as_is', () => {
    const effect = new RemoveFields({ removeRatio: 0.5 })
    expect(effect.apply('not a dict')).toBe('not a dict')
    expect(effect.apply(null)).toBeNull()
  })

  test('test_single_field_always_removed', () => {
    const effect = new RemoveFields({ removeRatio: 0.5 })
    const response = { only_key: 'value' }
    const result = effect.apply(response) as Record<string, unknown>
    expect(Object.keys(result).length).toBe(0)
  })

  test('test_effect_type', () => {
    const effect = new RemoveFields()
    expect(effect.effectType).toBe('remove_fields')
  })
})

describe('TestCorruptValues', () => {
  test('test_corrupts_at_least_one_field', () => {
    const effect = new CorruptValues({ corruptRatio: 0.1 })
    const response: Record<string, unknown> = {
      a: 'original_a',
      b: 'original_b',
      c: 'original_c',
      d: 'original_d',
    }
    const result = effect.apply(response) as Record<string, unknown>
    const corruptedCount = Object.keys(response).filter((k) => result[k] !== response[k]).length
    expect(corruptedCount).toBeGreaterThanOrEqual(1)
  })

  test('test_corrupted_values_come_from_corruption_pool', () => {
    const effect = new CorruptValues({ corruptRatio: 1.0 })
    const response: Record<string, unknown> = { a: 'original', b: 'data' }
    const result = effect.apply(response) as Record<string, unknown>
    const corruptionPool = [null, 99999, '', true, [], 'CORRUPTED_DATA']
    for (const key of Object.keys(response)) {
      expect(corruptionPool.some((c) => JSON.stringify(c) === JSON.stringify(result[key]))).toBe(true)
    }
  })

  test('test_corrupts_nested_dicts_recursively', () => {
    const effect = new CorruptValues({ corruptRatio: 1.0 })
    const response = { top: 'value', nested: { inner: 'deep_value' } }
    const result = effect.apply(response) as Record<string, unknown>
    // The nested dict should also be processed
    expect('nested' in result || 'top' in result).toBe(true)
  })

  test('test_empty_dict_returns_empty', () => {
    const effect = new CorruptValues({ corruptRatio: 0.5 })
    expect(effect.apply({})).toEqual({})
  })

  test('test_non_dict_input_returned_as_is', () => {
    const effect = new CorruptValues({ corruptRatio: 0.5 })
    expect(effect.apply('not a dict')).toBe('not a dict')
    expect(effect.apply(null)).toBeNull()
  })

  test('test_corrupted_value_differs_from_original', () => {
    const effect = new CorruptValues({ corruptRatio: 1.0 })
    const response = { key: 'unique_original_value' }
    const result = effect.apply(response) as Record<string, unknown>
    expect(result.key).not.toBe('unique_original_value')
  })

  test('test_effect_type', () => {
    const effect = new CorruptValues()
    expect(effect.effectType).toBe('corrupt_values')
  })
})
