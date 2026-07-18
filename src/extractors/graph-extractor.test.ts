import { describe, expect, test } from 'vitest'
import { extractGraphInteractions } from './graph-extractor.js'

/** Helper function to create a properly shaped node. */
function createMockNode(nodeId: string, messages: string[], dependencies: { node_id: string }[] = []) {
  // Create a result - the shape checks in the implementation will handle validation
  return {
    node_id: nodeId,
    result: { result: { message: { content: messages.map((msg) => ({ text: msg })) } } },
    dependencies,
  }
}

describe('graph-extractor', () => {
  test('test_graph_extractor_extract_interactions', () => {
    // Test extracting interactions from graph result
    const mockNode1 = createMockNode('node1', ['Message from node1'])
    const mockNode2 = createMockNode('node2', ['Message from node2'], [mockNode1])

    const mockGraphResult = { execution_order: [mockNode1, mockNode2] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toHaveLength(2)
    expect(result[0]!.node_name).toBe('node1')
    expect(result[0]!.messages).toEqual(['Message from node1'])
    expect(result[0]!.dependencies).toEqual([])
    expect(result[1]!.node_name).toBe('node2')
    expect(result[1]!.messages).toEqual(['Message from node2'])
    expect(result[1]!.dependencies).toEqual(['node1'])
  })

  test('test_graph_extractor_extract_interactions_multiple_messages', () => {
    // Test extracting interactions with multiple messages per node
    const mockNode = createMockNode('node1', ['First message', 'Second message'])

    const mockGraphResult = { execution_order: [mockNode] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.node_name).toBe('node1')
    expect(result[0]!.messages).toEqual(['First message', 'Second message'])
    expect(result[0]!.dependencies).toEqual([])
  })

  test('test_graph_extractor_extract_interactions_complex_dependencies', () => {
    // Test extracting interactions with complex dependency structure
    const mockNode1 = createMockNode('node1', ['Node1 message'])
    const mockNode2 = createMockNode('node2', ['Node2 message'])
    const mockNode3 = createMockNode('node3', ['Node3 message'], [mockNode1, mockNode2])

    const mockGraphResult = { execution_order: [mockNode1, mockNode2, mockNode3] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toHaveLength(3)
    expect(result[0]!.node_name).toBe('node1')
    expect(result[0]!.dependencies).toEqual([])
    expect(result[1]!.node_name).toBe('node2')
    expect(result[1]!.dependencies).toEqual([])
    expect(result[2]!.node_name).toBe('node3')
    expect(result[2]!.dependencies).toEqual(['node1', 'node2'])
  })

  test('test_graph_extractor_extract_interactions_empty', () => {
    // Test extracting interactions from empty graph result
    const mockGraphResult = { execution_order: [] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toEqual([])
  })

  test('test_graph_extractor_extract_interactions_single_node', () => {
    // Test extracting interactions from single node graph
    const mockNode = createMockNode('single_node', ['Single node message'])

    const mockGraphResult = { execution_order: [mockNode] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.node_name).toBe('single_node')
    expect(result[0]!.messages).toEqual(['Single node message'])
    expect(result[0]!.dependencies).toEqual([])
  })

  test('test_graph_extractor_extract_interactions_empty_messages', () => {
    // Test extracting interactions with empty message content
    const mockNode = createMockNode('node1', [])

    const mockGraphResult = { execution_order: [mockNode] }

    const result = extractGraphInteractions(mockGraphResult)

    expect(result).toHaveLength(1)
    expect(result[0]!.node_name).toBe('node1')
    expect(result[0]!.messages).toEqual([])
    expect(result[0]!.dependencies).toEqual([])
  })
})
