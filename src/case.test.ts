import { describe, expect, test } from 'vitest'
import { Case } from './case.js'
import type { Interaction } from './types/evaluation.js'

describe('Case', () => {
  test('test_create_minimal_case', () => {
    // Test creating a basic Case with only input
    const evaluationCase = new Case({ input: 'What is 2+2?' })
    expect(evaluationCase.input).toBe('What is 2+2?')
    expect(evaluationCase.name).toBeNull()
    expect(evaluationCase.expectedOutput).toBeNull()
    expect(evaluationCase.expectedTrajectory).toBeNull()
    expect(evaluationCase.expectedInteractions).toBeNull()
    expect(evaluationCase.metadata).toBeNull()
  })

  test('test_create_full_case', () => {
    // Test creating a Case with all fields. Interactions should be able to take in Interaction or dict.
    const interactions: Interaction[] = [
      { nodeName: 'math_agent', messages: ['2x2 is 4.'], dependencies: [] },
      { nodeName: 'math_agent', messages: ['2x2 is 4.'], dependencies: [] },
    ]
    const evaluationCase = new Case<string, string>({
      name: 'Math Test',
      input: 'What is 2+2?',
      expectedOutput: '4',
      expectedTrajectory: ['calculator'],
      expectedInteractions: interactions,
      metadata: { category: 'math', difficulty: 'easy' },
    })

    expect(evaluationCase.name).toBe('Math Test')
    expect(evaluationCase.input).toBe('What is 2+2?')
    expect(evaluationCase.expectedOutput).toBe('4')
    expect(evaluationCase.expectedTrajectory).toEqual(['calculator'])
    expect(evaluationCase.expectedInteractions).toEqual(interactions)
    expect(evaluationCase.metadata).toEqual({ category: 'math', difficulty: 'easy' })
  })

  test('test_case_with_different_types', () => {
    // Test Case with different input/output types
    const evaluationCase = new Case<number, number>({ input: 42, expectedOutput: 42.0 })

    expect(evaluationCase.input).toBe(42)
    expect(evaluationCase.expectedOutput).toBe(42.0)
  })

  test('test_case_with_interactions', () => {
    // Test Case with expectedInteractions with varying fields
    const interactions: Interaction[] = [
      { nodeName: 'planner', messages: ['plan'], dependencies: [] },
      { messages: ['execute'] },
    ]
    const evaluationCase = new Case<string, string>({ input: 'Complex task', expectedInteractions: interactions })

    expect(evaluationCase.expectedInteractions).toEqual(interactions)
  })

  test('test_case_with_interactions_error', () => {
    // Test Case with expectedInteractions with weird dict where weird dict would be empty
    const interactions = [{ hello: 'planner', hi: ['plan'] }, { messages: ['execute'] }] as unknown as Interaction[]
    const evaluationCase = new Case<string, string>({ input: 'Complex task', expectedInteractions: interactions })

    expect(evaluationCase.expectedInteractions).toEqual([{}, interactions[1]])
  })

  test('test_case_required_input', () => {
    // Test that input is required
    expect(() => new Case({} as never)).toThrow()
  })
})
