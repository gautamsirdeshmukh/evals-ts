import { describe, expect, test } from 'vitest'
import {
  type SwarmHandoff,
  extractSwarmHandoffs,
  extractSwarmInteractions,
  extractSwarmInteractionsFromHandoffs,
} from './swarm-extractor.js'

describe('swarm-extractor', () => {
  test('test_swarm_extractor_extract_handoffs_with_handoff', () => {
    // Test extracting handoffs from swarm result with handoff tool usage
    const mockSwarmResult = {
      results: {
        agent1: {
          result: {
            message: { content: [{ text: 'Hello from agent1' }] },
            metrics: { tool_metrics: { handoff_to_agent: { tool: { input: { agent_name: 'agent2' } } } } },
          },
        },
      },
    }

    const result = extractSwarmHandoffs(mockSwarmResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.from).toBe('agent1')
    expect(result[0]!.to).toBe('agent2')
    expect(result[0]!.messages).toEqual(['Hello from agent1'])
  })

  test('test_swarm_extractor_extract_handoffs_without_handoff', () => {
    // Test extracting handoffs from swarm result without handoff tool usage
    const mockSwarmResult = {
      results: {
        agent1: { result: { message: { content: [{ text: 'Hello from agent1' }] }, metrics: { tool_metrics: {} } } },
      },
    }

    const result = extractSwarmHandoffs(mockSwarmResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.from).toBe('agent1')
    expect(result[0]!.to).toBeNull()
    expect(result[0]!.messages).toEqual(['Hello from agent1'])
  })

  test('test_swarm_extractor_extract_handoffs_multiple_agents', () => {
    // Test extracting handoffs from multiple agents
    const mockSwarmResult = {
      results: {
        agent1: {
          result: {
            message: { content: [{ text: 'Message 1' }, { text: 'Message 2' }] },
            metrics: { tool_metrics: { handoff_to_agent: { tool: { input: { agent_name: 'agent2' } } } } },
          },
        },
        agent2: { result: { message: { content: [{ text: 'Final message' }] }, metrics: { tool_metrics: {} } } },
      },
    }

    const result = extractSwarmHandoffs(mockSwarmResult)

    expect(result).toHaveLength(2)
    expect(result[0]!.from).toBe('agent1')
    expect(result[0]!.to).toBe('agent2')
    expect(result[0]!.messages).toEqual(['Message 1', 'Message 2'])
    expect(result[1]!.from).toBe('agent2')
    expect(result[1]!.to).toBeNull()
    expect(result[1]!.messages).toEqual(['Final message'])
  })

  test('test_swarm_extractor_extract_handoffs_empty_result', () => {
    // Test extracting handoffs from empty swarm result
    const mockSwarmResult = { results: {} }

    const result = extractSwarmHandoffs(mockSwarmResult)

    expect(result).toEqual([])
  })

  test('test_swarm_extractor_extract_interactions_from_handoffs', () => {
    // Test converting handoffs to interactions format
    const handoffsInfo: SwarmHandoff[] = [
      { from: 'agent1', to: 'agent2', messages: ['Hello from agent1'] },
      { from: 'agent2', to: null, messages: ['Final message'] },
    ]

    const result = extractSwarmInteractionsFromHandoffs(handoffsInfo)

    expect(result).toHaveLength(2)
    expect(result[0]!.node_name).toBe('agent1')
    expect(result[0]!.messages).toEqual(['Hello from agent1'])
    expect(result[0]!.dependencies).toEqual([])
    expect(result[1]!.node_name).toBe('agent2')
    expect(result[1]!.messages).toEqual(['Final message'])
    expect(result[1]!.dependencies).toEqual(['agent1'])
  })

  test('test_swarm_extractor_extract_interactions_from_handoffs_complex', () => {
    // Test converting complex handoffs to interactions format
    const handoffsInfo: SwarmHandoff[] = [
      { from: 'agent1', to: 'agent2', messages: ['Message 1'] },
      { from: 'agent2', to: 'agent3', messages: ['Message 2'] },
      { from: 'agent3', to: null, messages: ['Message 3'] },
    ]

    const result = extractSwarmInteractionsFromHandoffs(handoffsInfo)

    expect(result).toHaveLength(3)
    expect(result[0]!.node_name).toBe('agent1')
    expect(result[0]!.dependencies).toEqual([])
    expect(result[1]!.node_name).toBe('agent2')
    expect(result[1]!.dependencies).toEqual(['agent1'])
    expect(result[2]!.node_name).toBe('agent3')
    expect(result[2]!.dependencies).toEqual(['agent2'])
  })

  test('test_swarm_extractor_extract_interactions_from_handoffs_empty', () => {
    // Test converting empty handoffs to interactions format
    const result = extractSwarmInteractionsFromHandoffs([])

    expect(result).toEqual([])
  })

  test('test_swarm_extractor_extract_interactions', () => {
    // Test extracting interactions directly from swarm result
    const mockSwarmResult = {
      results: {
        agent1: {
          result: {
            message: { content: [{ text: 'Hello from agent1' }] },
            metrics: { tool_metrics: { handoff_to_agent: { tool: { input: { agent_name: 'agent2' } } } } },
          },
        },
        agent2: { result: { message: { content: [{ text: 'Final message' }] }, metrics: { tool_metrics: {} } } },
      },
    }

    const result = extractSwarmInteractions(mockSwarmResult)

    expect(result).toHaveLength(2)
    expect(result[0]!.node_name).toBe('agent1')
    expect(result[0]!.messages).toEqual(['Hello from agent1'])
    expect(result[0]!.dependencies).toEqual([])
    expect(result[1]!.node_name).toBe('agent2')
    expect(result[1]!.messages).toEqual(['Final message'])
    expect(result[1]!.dependencies).toEqual(['agent1'])
  })

  test('test_swarm_extractor_extract_interactions_empty', () => {
    // Test extracting interactions from empty swarm result
    const mockSwarmResult = { results: {} }

    const result = extractSwarmInteractions(mockSwarmResult)

    expect(result).toEqual([])
  })
})
