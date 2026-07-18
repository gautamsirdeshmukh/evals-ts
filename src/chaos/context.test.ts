/** Unit tests for the chaos context module. */

import { describe, expect, test } from 'vitest'
import { ChaosCase } from './case.js'
import { currentChaosCase } from './context.js'

describe('TestContextVar', () => {
  test('test_default_is_none', () => {
    expect(currentChaosCase.get()).toBeNull()
  })

  test('test_set_and_get', () => {
    const evaluationCase = new ChaosCase({ name: 'test_case', input: 'hello' })
    const token = currentChaosCase.set(evaluationCase)
    try {
      expect(currentChaosCase.get()).toBe(evaluationCase)
      expect(currentChaosCase.get()!.name).toBe('test_case')
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_nested_set_and_reset', () => {
    const c1 = new ChaosCase({ name: 'outer', input: 'hello' })
    const c2 = new ChaosCase({ name: 'inner', input: 'world' })

    const token1 = currentChaosCase.set(c1)
    try {
      expect(currentChaosCase.get()!.name).toBe('outer')
      const token2 = currentChaosCase.set(c2)
      try {
        expect(currentChaosCase.get()!.name).toBe('inner')
      } finally {
        currentChaosCase.reset(token2)
      }
      expect(currentChaosCase.get()!.name).toBe('outer')
    } finally {
      currentChaosCase.reset(token1)
    }
  })

  test('test_reset_restores_none', () => {
    const evaluationCase = new ChaosCase({ name: 'test', input: 'hello' })
    const token = currentChaosCase.set(evaluationCase)
    currentChaosCase.reset(token)
    expect(currentChaosCase.get()).toBeNull()
  })
})
