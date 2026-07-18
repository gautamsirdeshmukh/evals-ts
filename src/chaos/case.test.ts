/** Unit tests for ChaosCase. */

import { describe, expect, test } from 'vitest'
import { Case } from '../case.js'
import { ChaosCase } from './case.js'
import { CorruptValues, Timeout, TruncateFields } from './effects.js'

describe('TestChaosCase', () => {
  test('test_baseline_case_has_no_effects', () => {
    const evaluationCase = new ChaosCase({ name: 'baseline', input: 'hello' })
    expect(evaluationCase.toolEffects).toEqual({})
  })

  test('test_case_with_effects', () => {
    const evaluationCase = new ChaosCase({
      name: 'search_timeout',
      input: 'hello',
      effects: { toolEffects: { search_tool: [new Timeout()] } },
    })
    expect(Object.keys(evaluationCase.toolEffects).length).toBe(1)
    expect(evaluationCase.toolEffects.search_tool![0]).toBeInstanceOf(Timeout)
  })

  test('test_case_with_multiple_tools', () => {
    const evaluationCase = new ChaosCase({
      name: 'compound',
      input: 'hello',
      effects: {
        toolEffects: {
          search_tool: [new Timeout()],
          db_tool: [new CorruptValues({ corruptRatio: 0.8 })],
        },
      },
    })
    expect(Object.keys(evaluationCase.toolEffects).length).toBe(2)
  })

  test('test_case_with_multiple_effects_per_tool', () => {
    // Multiple effects for one tool should be rejected.
    expect(
      () =>
        new ChaosCase({
          name: 'multi_effect',
          input: 'hello',
          effects: {
            toolEffects: {
              tool_a: [new TruncateFields({ maxLength: 5 }), new CorruptValues({ corruptRatio: 0.3 })],
            },
          },
        }),
    ).toThrow(/only 1 is allowed/)
  })

  test('test_unknown_effect_category_raises', () => {
    // Unknown effect category keys should be rejected.
    expect(
      () =>
        new ChaosCase({
          name: 'bad_category',
          input: 'hello',
          effects: { invalid_category: { tool_a: [new Timeout()] } } as never,
        }),
    ).toThrow(/Unknown effect categories/)
  })

  test('test_inherits_case_fields', () => {
    const evaluationCase = new ChaosCase({
      name: 'with_expected',
      input: 'hello',
      expectedOutput: 'world',
      expectedTrajectory: ['tool_a'],
      metadata: { key: 'value' },
      effects: { toolEffects: { tool_a: [new Timeout()] } },
    })
    expect(evaluationCase.input).toBe('hello')
    expect(evaluationCase.expectedOutput).toBe('world')
    expect(evaluationCase.expectedTrajectory).toEqual(['tool_a'])
    expect(evaluationCase.metadata).toEqual({ key: 'value' })
  })

  test('test_repr_shows_effects', () => {
    const evaluationCase = new ChaosCase({
      name: 'test',
      input: 'hello',
      effects: { toolEffects: { tool: [new Timeout()] } },
    })
    const reprStr = evaluationCase.toString()
    expect(reprStr).toContain('test')
    expect(reprStr).toContain('Timeout')
  })

  test('test_model_dump_preserves_concrete_fields', () => {
    // Verify discriminated union serialization preserves all concrete fields.
    const evaluationCase = new ChaosCase({
      name: 'serialization_test',
      input: 'hello',
      effects: { toolEffects: { search_tool: [new Timeout({ errorMessage: 'custom timeout' })] } },
    })
    const dumped = evaluationCase.toJSON()
    const effectData = (dumped.effects as any).tool_effects.search_tool[0]
    expect(effectData.effect_type).toBe('timeout')
    expect(effectData.error_message).toBe('custom timeout')
  })

  test('test_model_dump_roundtrip', () => {
    // Verify full round-trip serialization/deserialization.
    const evaluationCase = new ChaosCase({
      name: 'roundtrip',
      input: 'hello',
      effects: {
        toolEffects: {
          tool_a: [new Timeout()],
          tool_b: [new TruncateFields({ maxLength: 5 })],
        },
      },
    })
    const dumped = evaluationCase.toJSON()
    const restored = ChaosCase.fromJSON(dumped)
    expect(restored.toolEffects.tool_a![0]).toBeInstanceOf(Timeout)
    expect(restored.toolEffects.tool_b![0]).toBeInstanceOf(TruncateFields)
    expect((restored.toolEffects.tool_b![0] as TruncateFields).maxLength).toBe(5)
  })
})

describe('TestChaosCaseExpand', () => {
  test('test_expand_with_baseline', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' }), new Case({ name: 'case_b', input: 'world' })]
    const effectMaps = {
      search_timeout: { toolEffects: { search_tool: [new Timeout()] } },
      db_corrupt: { toolEffects: { db_tool: [new CorruptValues({ corruptRatio: 0.8 })] } },
    }
    const result = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    // 2 cases × (2 effect maps + 1 baseline) = 6
    expect(result.length).toBe(6)
  })

  test('test_expand_without_baseline', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' }), new Case({ name: 'case_b', input: 'world' })]
    const effectMaps = { search_timeout: { toolEffects: { search_tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps)
    // 2 cases × 1 effect map = 2 (no baseline by default)
    expect(result.length).toBe(2)
  })

  test('test_expand_baseline_names', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const effectMaps = { timeout: { toolEffects: { tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const names = result.map((c) => c.name)
    expect(names).toContain('case_a|baseline')
  })

  test('test_expand_uses_dict_keys_as_names', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const effectMaps = { search_timeout: { toolEffects: { search_tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps)
    expect(result[0]!.name).toBe('case_a|search_timeout')
  })

  test('test_expand_compound_effect_name', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const effectMaps = {
      multi_failure: {
        toolEffects: {
          search_tool: [new Timeout()],
          db_tool: [new CorruptValues()],
        },
      },
    }
    const result = ChaosCase.expand(cases, effectMaps)
    expect(result[0]!.name).toBe('case_a|multi_failure')
  })

  test('test_expand_unique_session_ids', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' }), new Case({ name: 'case_b', input: 'world' })]
    const effectMaps = { timeout: { toolEffects: { tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps)
    const sessionIds = result.map((c) => c.sessionId)
    expect(new Set(sessionIds).size).toBe(sessionIds.length)
  })

  test('test_expand_preserves_case_fields', () => {
    const cases = [
      new Case({
        name: 'case_a',
        input: 'hello',
        expectedOutput: 'world',
        expectedTrajectory: ['tool_a'],
        metadata: { key: 'value' },
      }),
    ]
    const effectMaps = { timeout: { toolEffects: { tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps)
    const expanded = result[0]!
    expect(expanded.input).toBe('hello')
    expect(expanded.expectedOutput).toBe('world')
    expect(expanded.expectedTrajectory).toEqual(['tool_a'])
    expect(expanded.metadata).toEqual({ key: 'value' })
  })

  test('test_expand_baseline_has_empty_effects', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const effectMaps = { timeout: { toolEffects: { tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const baseline = result.filter((c) => c.name?.includes('baseline'))[0]!
    expect(baseline.toolEffects).toEqual({})
  })

  test('test_expand_empty_effect_maps_with_baseline', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const result = ChaosCase.expand(cases, {}, { includeNoEffectBaseline: true })
    // Only baseline
    expect(result.length).toBe(1)
    expect(result[0]!.name).toContain('baseline')
  })

  test('test_expand_empty_effect_maps_without_baseline', () => {
    const cases = [new Case({ name: 'case_a', input: 'hello' })]
    const result = ChaosCase.expand(cases, {})
    // No baseline by default, no effect maps → empty
    expect(result.length).toBe(0)
  })

  test('test_expand_case_without_name', () => {
    const cases = [new Case({ input: 'hello' })]
    const effectMaps = { timeout: { toolEffects: { tool: [new Timeout()] } } }
    const result = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
    const names = result.map((c) => c.name)
    expect(names).toContain('baseline')
    expect(names).toContain('timeout')
  })
})
