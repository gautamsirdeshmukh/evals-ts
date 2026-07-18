/** Unit tests for ChaosPlugin. */

import { beforeEach, describe, expect, test } from 'vitest'
import { ChaosCase } from './case.js'
import { currentChaosCase } from './context.js'
import { NetworkError, Timeout, TruncateFields } from './effects.js'
import { ChaosPlugin } from './plugin.js'

let chaosPlugin: ChaosPlugin

beforeEach(() => {
  chaosPlugin = new ChaosPlugin()
})

/** Create a mock BeforeToolCallEvent. */
function beforeEvent(): { toolUse: { name: string }; cancel: string | null | false } {
  return { toolUse: { name: 'search_tool' }, cancel: null }
}

/** Create a mock AfterToolCallEvent with list content. */
function afterEvent(): {
  toolUse: { name: string }
  result: { content: { text: string }[]; status: string; toolUseId: string }
} {
  return {
    toolUse: { name: 'search_tool' },
    result: {
      content: [{ text: JSON.stringify({ title: 'Long Title Here', count: 42 }) }],
      status: 'success',
      toolUseId: 'tool-123',
    },
  }
}

describe('TestChaosPluginBeforeToolCall', () => {
  test('test_no_case_active_does_nothing', () => {
    const event = beforeEvent()
    const token = currentChaosCase.set(null)
    try {
      chaosPlugin.beforeToolCall(event as never)
      expect(event.cancel).toBeNull()
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_case_without_matching_tool_does_nothing', () => {
    const event = beforeEvent()
    const evaluationCase = new ChaosCase({
      name: 'other_tool_fails',
      input: 'test',
      effects: { toolEffects: { other_tool: [new Timeout()] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.beforeToolCall(event as never)
      expect(event.cancel).toBeNull()
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_pre_hook_effect_cancels_tool', () => {
    const event = beforeEvent()
    const evaluationCase = new ChaosCase({
      name: 'search_timeout',
      input: 'test',
      effects: { toolEffects: { search_tool: [new Timeout()] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.beforeToolCall(event as never)
      expect(event.cancel).toBe('Tool call timed out')
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_post_hook_effect_does_not_cancel_tool', () => {
    const event = beforeEvent()
    const evaluationCase = new ChaosCase({
      name: 'search_truncated',
      input: 'test',
      effects: { toolEffects: { search_tool: [new TruncateFields({ maxLength: 5 })] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.beforeToolCall(event as never)
      expect(event.cancel).toBeNull()
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_multiple_pre_hook_effects', () => {
    // Multiple effects per tool should be rejected.
    expect(
      () =>
        new ChaosCase({
          name: 'multi_pre',
          input: 'test',
          effects: {
            toolEffects: {
              search_tool: [new Timeout(), new NetworkError()],
            },
          },
        }),
    ).toThrow(/only 1 is allowed/)
  })
})

describe('TestChaosPluginAfterToolCall', () => {
  test('test_no_case_active_does_nothing', () => {
    const event = afterEvent()
    const token = currentChaosCase.set(null)
    try {
      const originalContent = event.result.content[0]!.text
      chaosPlugin.afterToolCall(event as never)
      expect(event.result.content[0]!.text).toBe(originalContent)
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_case_without_matching_tool_does_nothing', () => {
    const event = afterEvent()
    const evaluationCase = new ChaosCase({
      name: 'other_tool',
      input: 'test',
      effects: { toolEffects: { other_tool: [new TruncateFields({ maxLength: 3 })] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      const originalContent = event.result.content[0]!.text
      chaosPlugin.afterToolCall(event as never)
      expect(event.result.content[0]!.text).toBe(originalContent)
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_post_hook_corrupts_json_text_blocks', () => {
    const event = afterEvent()
    const evaluationCase = new ChaosCase({
      name: 'truncate',
      input: 'test',
      effects: { toolEffects: { search_tool: [new TruncateFields({ maxLength: 3 })] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.afterToolCall(event as never)
      const corrupted = JSON.parse(event.result.content[0]!.text) as { title: string; count: number }
      expect(corrupted.title).toBe('Lon')
      expect(corrupted.count).toBe(42) // non-string preserved
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_pre_hook_effect_ignored_in_after_hook', () => {
    const event = afterEvent()
    const evaluationCase = new ChaosCase({
      name: 'pre_only',
      input: 'test',
      effects: { toolEffects: { search_tool: [new Timeout()] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      const originalContent = event.result.content[0]!.text
      chaosPlugin.afterToolCall(event as never)
      expect(event.result.content[0]!.text).toBe(originalContent)
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_none_result_is_skipped', () => {
    const event = { toolUse: { name: 'search_tool' }, result: null }
    const evaluationCase = new ChaosCase({
      name: 'truncate',
      input: 'test',
      effects: { toolEffects: { search_tool: [new TruncateFields({ maxLength: 3 })] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.afterToolCall(event as never) // Should not raise
    } finally {
      currentChaosCase.reset(token)
    }
  })

  test('test_plain_text_truncation', () => {
    // Test that plain (non-JSON) text blocks get truncated if effect has maxLength.
    const event = {
      toolUse: { name: 'search_tool' },
      result: {
        content: [{ text: 'This is plain text, not JSON' }],
        status: 'success',
        toolUseId: 'tool-456',
      },
    }
    const evaluationCase = new ChaosCase({
      name: 'truncate',
      input: 'test',
      effects: { toolEffects: { search_tool: [new TruncateFields({ maxLength: 4 })] } },
    })
    const token = currentChaosCase.set(evaluationCase)
    try {
      chaosPlugin.afterToolCall(event as never)
      expect(event.result.content[0]!.text).toBe('This')
    } finally {
      currentChaosCase.reset(token)
    }
  })
})
