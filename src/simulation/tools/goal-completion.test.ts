/** Tests for goal completion assessment tool. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { formatConversationForAssessment, getConversationGoalCompletion } from './goal-completion.js'

// Mock the SDK Agent. Python patches `strands_evals.simulation.tools.goal_completion.Agent`.
const sdkMocks = vi.hoisted(() => ({
  response: 'Assessment' as unknown,
  invokeArgs: [] as unknown[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      async invoke(prompt: unknown): Promise<unknown> {
        sdkMocks.invokeArgs.push(prompt)
        return sdkMocks.response
      }
    },
  }
})

beforeEach(() => {
  sdkMocks.response = 'Assessment'
  sdkMocks.invokeArgs = []
})

afterEach(() => {
  vi.clearAllMocks()
})

/** Fixture providing a sample conversation. */
function sampleConversation(): { role: string; content: unknown }[] {
  return [
    { role: 'user', content: 'I want to book a flight to Tokyo' },
    { role: 'assistant', content: 'I can help with that. What dates?' },
    { role: 'user', content: 'Next month' },
  ]
}

/** Fixture providing conversation with content blocks. */
function sampleConversationWithBlocks(): { role: string; content: unknown }[] {
  return [
    { role: 'user', content: [{ text: 'Hello' }] },
    { role: 'assistant', content: [{ text: 'Hi there' }, { text: 'How can I help?' }] },
  ]
}

describe('goal-completion', () => {
  test('test_format_conversation_simple', () => {
    // Test formatting simple conversation.
    const result = formatConversationForAssessment(sampleConversation())

    expect(result).toContain('USER: I want to book a flight to Tokyo')
    expect(result).toContain('ASSISTANT: I can help with that. What dates?')
    expect(result).toContain('USER: Next month')
    expect((result.match(/\n\n/g) ?? []).length).toBe(2) // Two separators for three turns
  })

  test('test_format_conversation_with_content_blocks', () => {
    // Test formatting conversation with content blocks.
    const result = formatConversationForAssessment(sampleConversationWithBlocks())

    expect(result).toContain('USER: Hello')
    expect(result).toContain('ASSISTANT: Hi there How can I help?')
  })

  test('test_format_conversation_mixed_formats', () => {
    // Test formatting conversation with mixed string and block formats.
    const conversation = [
      { role: 'user', content: 'String content' },
      { role: 'assistant', content: [{ text: 'Block content' }] },
    ]

    const result = formatConversationForAssessment(conversation)

    expect(result).toContain('USER: String content')
    expect(result).toContain('ASSISTANT: Block content')
  })

  test('test_format_conversation_empty_list', () => {
    // Test formatting empty conversation raises error.
    expect(() => formatConversationForAssessment([])).toThrow(/No valid conversation turns found/)
  })

  test('test_format_conversation_invalid_turn_type', () => {
    // Test formatting conversation with invalid turn type.
    expect(() => formatConversationForAssessment(['not a dict'])).toThrow(/must be a dictionary/)
  })

  test('test_format_conversation_missing_role', () => {
    // Test formatting conversation skips turns with missing role.
    const conversation = [
      { role: 'user', content: 'Valid turn' },
      { content: 'Missing role' },
      { role: 'assistant', content: 'Another valid turn' },
    ]

    const result = formatConversationForAssessment(conversation)

    expect(result).toContain('USER: Valid turn')
    expect(result).toContain('ASSISTANT: Another valid turn')
    expect(result).not.toContain('Missing role')
  })

  test('test_format_conversation_missing_content', () => {
    // Test formatting conversation skips turns with missing content.
    const conversation = [
      { role: 'user', content: 'Valid turn' },
      { role: 'assistant' },
      { role: 'user', content: 'Another valid turn' },
    ]

    const result = formatConversationForAssessment(conversation)

    expect(result).toContain('USER: Valid turn')
    expect(result).toContain('USER: Another valid turn')
    expect((result.match(/ASSISTANT/g) ?? []).length).toBe(0)
  })

  test('test_format_conversation_empty_strings', () => {
    // Test formatting conversation skips turns with empty strings.
    const conversation = [
      { role: 'user', content: 'Valid turn' },
      { role: '', content: 'Empty role' },
      { role: 'assistant', content: '' },
    ]

    const result = formatConversationForAssessment(conversation)

    expect(result).toContain('USER: Valid turn')
    expect(result).not.toContain('Empty role')
  })

  test('test_format_conversation_whitespace_handling', () => {
    // Test formatting conversation strips whitespace.
    const conversation = [{ role: '  user  ', content: '  Content with spaces  ' }]

    const result = formatConversationForAssessment(conversation)

    expect(result).toContain('USER: Content with spaces')
  })

  test('test_format_conversation_invalid_content_type', () => {
    // Test formatting conversation with invalid content type logs warning.
    const conversation = [
      { role: 'user', content: 'Valid' },
      { role: 'assistant', content: 123 }, // Invalid type
    ]

    // Should not raise, but skip invalid turn
    const result = formatConversationForAssessment(conversation)
    expect(result).toContain('USER: Valid')
  })

  test('test_get_conversation_goal_completion', async () => {
    // Test goal completion assessment.
    sdkMocks.response = 'Score: 3 - Goal fully met'

    const result = await getConversationGoalCompletion('Book a flight to Tokyo', sampleConversation())

    expect(result).toBe('Score: 3 - Goal fully met')
    expect(sdkMocks.invokeArgs).toHaveLength(1)
  })

  test('test_get_conversation_goal_completion_formats_prompt', async () => {
    // Test goal completion formats prompt correctly.
    sdkMocks.response = 'Assessment'

    await getConversationGoalCompletion('Test goal', sampleConversation())

    // Verify prompt contains goal and conversation
    const callArg = sdkMocks.invokeArgs[0] as string
    expect(callArg).toContain('Test goal')
    expect(callArg).toContain('USER:')
    expect(callArg).toContain('ASSISTANT:')
  })

  test('test_get_conversation_goal_completion_empty_conversation', async () => {
    // Test goal completion with empty conversation raises error.
    await expect(getConversationGoalCompletion('Test goal', [])).rejects.toThrow()
  })

  test('test_get_conversation_goal_completion_invalid_conversation', async () => {
    // Test goal completion with invalid conversation raises error.
    await expect(
      getConversationGoalCompletion('Test goal', ['not', 'valid'] as unknown as { role?: string; content?: unknown }[]),
    ).rejects.toThrow()
  })
})
