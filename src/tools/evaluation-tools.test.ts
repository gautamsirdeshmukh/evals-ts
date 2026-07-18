import { describe, expect, test } from 'vitest'
import { anyOrderMatchScorer, exactMatchScorer, inOrderMatchScorer } from './evaluation-tools.js'

describe('evaluation-tools', () => {
  test('test_exact_match_scorer_perfect_match', () => {
    // Test exact match with perfect match
    const actual = ['step1', 'step2', 'step3']
    const expected = ['step1', 'step2', 'step3']
    expect(exactMatchScorer(actual, expected)).toBe(1.0)
  })

  test('test_exact_match_scorer_no_match', () => {
    // Test exact match with no match
    const actual = ['step1', 'step2', 'step3']
    const expected = ['step4', 'step5', 'step6']
    expect(exactMatchScorer(actual, expected)).toBe(0.0)
  })

  test('test_exact_match_scorer_partial_match', () => {
    // Test exact match with partial match
    const actual = ['step1', 'step2', 'wrong']
    const expected = ['step1', 'step2', 'step3']
    expect(exactMatchScorer(actual, expected)).toBe(2 / 3)
  })

  test('test_exact_match_scorer_uneven_match_1', () => {
    // Test exact match with uneven match
    const actual = ['step2', 'wrong']
    const expected = ['step1', 'step2', 'step3']
    expect(exactMatchScorer(actual, expected)).toBe(0.0)
  })

  test('test_exact_match_scorer_uneven_match_2', () => {
    // Test exact match with uneven match
    const actual = ['step2', 'step1', 'step3', 'step4']
    const expected = ['step1', 'step2', 'step3']
    expect(exactMatchScorer(actual, expected)).toBe(1 / 3)
  })

  test('test_in_order_match_scorer_perfect_order', () => {
    // Test in-order match with perfect order
    const actual = ['step1', 'step2', 'step3']
    const expected = ['step1', 'step2', 'step3']
    expect(inOrderMatchScorer(actual, expected)).toBe(1.0)
  })

  test('test_in_order_match_scorer_with_extras', () => {
    // Test in-order match with extra actions
    const actual = ['step1', 'extra', 'step2', 'step3']
    const expected = ['step1', 'step2', 'step3']
    expect(inOrderMatchScorer(actual, expected)).toBe(1.0)
  })

  test('test_in_order_match_scorer_partial_order', () => {
    // Test in-order match with partial order
    const actual = ['step1', 'step2']
    const expected = ['step1', 'step2', 'step3']
    expect(inOrderMatchScorer(actual, expected)).toBe(2 / 3)
  })

  test('test_in_order_match_scorer_wrong_order', () => {
    // Test in-order match with wrong order
    const actual = ['step2', 'step1', 'step3']
    const expected = ['step1', 'step2', 'step3']
    expect(inOrderMatchScorer(actual, expected)).toBe(1 / 3) // Only step3 matches in order
  })

  test('test_in_order_match_scorer_empty_actual', () => {
    // Test in-order match with empty actual
    const actual: string[] = []
    const expected = ['step1', 'step2', 'step3']
    expect(inOrderMatchScorer(actual, expected)).toBe(0)
  })

  test('test_in_order_match_scorer_empty_expected', () => {
    // Test in-order match with empty expected
    const actual = ['step1', 'step2', 'step3']
    const expected: string[] = []
    expect(inOrderMatchScorer(actual, expected)).toBe(1)
  })

  test('test_any_order_match_scorer_perfect_match', () => {
    // Test any-order match with all actions present
    const actual = ['step3', 'step1', 'step2']
    const expected = ['step1', 'step2', 'step3']
    expect(anyOrderMatchScorer(actual, expected)).toBe(1.0)
  })

  test('test_any_order_match_scorer_with_extras', () => {
    // Test any-order match with extra actions
    const actual = ['step3', 'extra', 'step1', 'step2']
    const expected = ['step1', 'step2', 'step3']
    expect(anyOrderMatchScorer(actual, expected)).toBe(1.0)
  })

  test('test_any_order_match_scorer_partial_match', () => {
    // Test any-order match with partial match
    const actual = ['step1', 'step2']
    const expected = ['step1', 'step2', 'step3']
    expect(anyOrderMatchScorer(actual, expected)).toBe(2 / 3)
  })

  test('test_any_order_match_scorer_empty_actual', () => {
    // Test any-order match with empty actual
    const actual: string[] = []
    const expected = ['step1', 'step2', 'step3']
    expect(anyOrderMatchScorer(actual, expected)).toBe(0)
  })

  test('test_any_order_match_scorer_empty_expected', () => {
    // Test any-order match with empty expected
    const actual = ['step1', 'step2', 'step3']
    const expected: string[] = []
    expect(anyOrderMatchScorer(actual, expected)).toBe(1)
  })
})
