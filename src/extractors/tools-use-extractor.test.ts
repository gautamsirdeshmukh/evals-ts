import type { Agent } from '@strands-agents/sdk'
import { describe, expect, test } from 'vitest'
import {
  extractAgentToolsUsedFromMessages,
  extractAgentToolsUsedFromMetrics,
  extractToolsDescription,
} from './tools-use-extractor.js'

describe('tools-use-extractor', () => {
  test('test_tools_use_extractor_extract_from_messages_with_tools', () => {
    // Test extracting tool usage from messages with tool usage
    const messages = [
      { role: 'user', content: [{ text: 'Calculate 2+2' }] },
      {
        role: 'assistant',
        content: [
          { text: "I'll calculate 2+2 for you." },
          {
            toolUse: {
              toolUseId: 'tooluse_e4VwyXRiT_ymWiTKfU5cLw',
              name: 'calculator',
              input: { expression: '2+2' },
            },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            toolResult: {
              status: 'success',
              content: [{ text: 'Result: 4' }],
              toolUseId: 'tooluse_e4VwyXRiT_ymWiTKfU5cLw',
            },
          },
        ],
      },
      { role: 'assistant', content: [{ text: 'The result of 2+2 is **4**.' }] },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBe('Result: 4')
    expect(result[0]!.is_error).toBe(false)
  })

  test('test_tools_use_extractor_extract_from_messages_with_multiple_tools', () => {
    // Test extracting multiple tool usages from messages
    const messages = [
      { role: 'user', content: [{ text: 'Calculate 2+2 and search for weather' }] },
      {
        role: 'assistant',
        content: [
          { text: "I'll calculate and search for you." },
          { toolUse: { toolUseId: 'tool1', name: 'calculator', input: { expression: '2+2' } } },
          { toolUse: { toolUseId: 'tool2', name: 'web_search', input: { query: 'current weather' } } },
        ],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: 'Result: 4' }], toolUseId: 'tool1' } }],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: 'Sunny, 25°C' }], toolUseId: 'tool2' } }],
      },
      { role: 'assistant', content: [{ text: 'Results: 4 and sunny weather.' }] },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(2)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBe('Result: 4')
    expect(result[0]!.is_error).toBe(false)
    expect(result[1]!.name).toBe('web_search')
    expect(result[1]!.input).toEqual({ query: 'current weather' })
    expect(result[1]!.tool_result).toBe('Sunny, 25°C')
    expect(result[1]!.is_error).toBe(false)
  })

  test('test_tools_use_extractor_extract_from_messages_no_tools', () => {
    // Test extracting tool usage from messages without tool usage
    const messages = [
      { role: 'user', content: [{ text: 'Hello' }] },
      { role: 'assistant', content: [{ text: 'Hello! How can I help you?' }] },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toEqual([])
  })

  test('test_tools_use_extractor_extract_from_messages_with_error', () => {
    // Test extracting tool usage from messages with error status
    const messages = [
      { role: 'user', content: [{ text: 'Calculate invalid' }] },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'tool_123', name: 'calculator', input: { expression: 'invalid' } } }],
      },
      {
        role: 'user',
        content: [
          { toolResult: { status: 'error', content: [{ text: 'Invalid expression' }], toolUseId: 'tool_123' } },
        ],
      },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.tool_result).toBe('Invalid expression')
    expect(result[0]!.is_error).toBe(true)
  })

  test('test_tools_use_extractor_extract_from_messages_empty', () => {
    // Test extracting tool usage from empty messages
    const result = extractAgentToolsUsedFromMessages([])
    expect(result).toEqual([])
  })

  test('test_tools_use_extractor_extract_from_messages_malformed', () => {
    // Test extracting tool usage from malformed messages
    const messages = [
      { role: 'assistant', content: [{ text: 'Response without tool' }] },
      { role: 'assistant', content: [{ text: 'Response with empty tool' }, { toolUse: {} }] },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(0)
  })

  test('test_tools_use_extractor_extract_from_messages_no_tool_result', () => {
    // Test extracting tool usage when no tool result follows
    const messages = [
      {
        role: 'assistant',
        content: [{ text: "I'll use a tool." }, { toolUse: { name: 'calculator', input: { expression: '2+2' } } }],
      },
      // No following user message with tool result
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBeNull()
    expect(result[0]!.is_error).toBe(false)
  })

  test('test_tools_use_extractor_extract_from_messages_malformed_tool_result', () => {
    // Test extracting tool usage with malformed tool result
    const messages = [
      {
        role: 'assistant',
        content: [{ text: "I'll use a tool." }, { toolUse: { name: 'calculator', input: { expression: '2+2' } } }],
      },
      {
        role: 'user',
        content: [{ toolResult: {} }], // Missing content field
      },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBeNull()
  })

  test('test_tools_use_extractor_extract_from_metrics', () => {
    // Test extracting tool usage from agent metrics
    const mockAgentResult = {
      metrics: {
        tool_metrics: {
          calculator: {
            tool: { toolUseId: 'tooluse_lFRWxFVQTGCzzlw7dW4bAw', name: 'calculator', input: { expression: '4^4' } },
            call_count: 3,
            success_count: 3,
            error_count: 0,
            total_time: 0.05285072326660156,
          },
        },
      },
    }

    const result = extractAgentToolsUsedFromMetrics(mockAgentResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '4^4' })
    expect(result[0]!.call_count).toBe(3)
    expect(result[0]!.success_count).toBe(3)
    expect(result[0]!.total_time).toBe(0.05285072326660156)
  })

  test('test_tools_use_extractor_extract_from_metrics_empty', () => {
    // Test extracting tool usage from empty metrics
    const mockAgentResult = { metrics: { tool_metrics: {} } }

    const result = extractAgentToolsUsedFromMetrics(mockAgentResult)

    expect(result).toEqual([])
  })

  test('test_tools_use_extractor_extract_tools_description_short', () => {
    // Test extracting tool descriptions in short format
    const mockAgent = {
      toolRegistry: {
        getAllToolsConfig: () => ({
          calculator: {
            name: 'calculator',
            description: 'Performs mathematical calculations',
            inputSchema: { expression: 'string' },
          },
          calculator2: {
            name: 'calculator2',
            description: 'Performs mathematical calculations 2',
            inputSchema: { expression: 'string' },
          },
        }),
      },
    } as unknown as Agent

    const result = extractToolsDescription(mockAgent, true)

    expect(result).toEqual({
      calculator: 'Performs mathematical calculations',
      calculator2: 'Performs mathematical calculations 2',
    })
  })

  test('test_tools_use_extractor_extract_tools_description_full', () => {
    // Test extracting tool descriptions in full format
    const mockConfig = {
      calculator: {
        name: 'calculator',
        description: 'Performs mathematical calculations',
        inputSchema: { expression: 'string' },
      },
      calculator2: {
        name: 'calculator2',
        description: 'Performs mathematical calculations 2',
        inputSchema: { expression: 'string' },
      },
    }
    const mockAgent = { toolRegistry: { getAllToolsConfig: () => mockConfig } } as unknown as Agent

    const result = extractToolsDescription(mockAgent, false)

    expect(result).toEqual(mockConfig)
  })

  test('test_tools_use_extractor_extract_tools_description_empty', () => {
    // Test extracting tool descriptions from agent with no tools
    const mockAgent = { toolRegistry: { getAllToolsConfig: () => ({}) } } as unknown as Agent

    const result = extractToolsDescription(mockAgent, true)

    expect(result).toEqual({})
  })

  test('test_tools_use_extractor_extract_from_messages_user_message_without_tool_result', () => {
    // Test extracting tool usage when user message content lacks toolResult key.
    const messages = [
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'tool_abc', name: 'calculator', input: { expression: '5+5' } } }],
      },
      {
        role: 'user',
        content: [{ text: 'Some user text without toolResult' }], // No toolResult key
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: 'Result: 10' }], toolUseId: 'tool_abc' } }],
      },
    ]
    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(1)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '5+5' })
    expect(result[0]!.tool_result).toBe('Result: 10')
    expect(result[0]!.is_error).toBe(false)
  })

  test('test_tools_use_extractor_extract_from_messages_parallel_tool_calls', () => {
    // Test extracting multiple parallel tool calls with results in same user message.
    const messages = [
      { role: 'user', content: [{ text: 'Calculate 2+2 and 3+3' }] },
      {
        role: 'assistant',
        content: [
          { toolUse: { toolUseId: 'tool_1', name: 'calculator', input: { expression: '2+2' } } },
          { toolUse: { toolUseId: 'tool_2', name: 'calculator', input: { expression: '3+3' } } },
        ],
      },
      {
        role: 'user',
        content: [
          { toolResult: { status: 'success', content: [{ text: '4' }], toolUseId: 'tool_1' } },
          { toolResult: { status: 'success', content: [{ text: '6' }], toolUseId: 'tool_2' } },
        ],
      },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(2)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBe('4')
    expect(result[1]!.name).toBe('calculator')
    expect(result[1]!.input).toEqual({ expression: '3+3' })
    expect(result[1]!.tool_result).toBe('6')
  })

  test('test_tools_use_extractor_extract_from_messages_reused_tool_ids', () => {
    // Test extracting tool calls when tool IDs are reused across the session.
    const messages = [
      { role: 'user', content: [{ text: 'Calculate 2+2' }] },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'call_123', name: 'calculator', input: { expression: '2+2' } } }],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: '4' }], toolUseId: 'call_123' } }],
      },
      { role: 'assistant', content: [{ text: 'The answer is 4' }] },
      { role: 'user', content: [{ text: 'Now calculate 5+5' }] },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'call_123', name: 'calculator', input: { expression: '5+5' } } }],
      },
      {
        role: 'user',
        content: [{ toolResult: { status: 'success', content: [{ text: '10' }], toolUseId: 'call_123' } }],
      },
    ]

    const result = extractAgentToolsUsedFromMessages(messages)

    expect(result).toHaveLength(2)
    expect(result[0]!.name).toBe('calculator')
    expect(result[0]!.input).toEqual({ expression: '2+2' })
    expect(result[0]!.tool_result).toBe('4')
    expect(result[1]!.name).toBe('calculator')
    expect(result[1]!.input).toEqual({ expression: '5+5' })
    expect(result[1]!.tool_result).toBe('10')
  })
})
