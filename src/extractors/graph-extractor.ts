/**
 * Extract interaction information from graph execution results.
 *
 * Mirrors the Python `strands_evals.extractors.graph_extractor` module. The input is a
 * `GraphResult`-like object from a Strands graph execution; it is typed loosely here because the
 * TypeScript SDK does not export the `GraphResult` result type, and the extractor only reads a small
 * duck-typed slice of it (`executionOrder`, each node's `nodeId`, `result`, and `dependencies`).
 */

/** A graph node's dependency, exposing its `nodeId`. */
interface GraphNodeDependency {
  node_id?: string
  nodeId?: string
}

/** A node in a graph's execution order. */
interface GraphNode {
  node_id?: string
  nodeId?: string
  result?: unknown
  dependencies?: GraphNodeDependency[]
}

/** A `GraphResult`-like object exposing its execution order. */
interface GraphResultLike {
  execution_order?: GraphNode[]
  executionOrder?: GraphNode[]
}

/** An extracted graph interaction: node name, its dependencies, and its messages. */
export interface GraphInteraction {
  node_name: string | undefined
  dependencies: (string | undefined)[]
  messages: unknown[]
}

function nodeId(node: GraphNode | GraphNodeDependency): string | undefined {
  return node.node_id ?? node.nodeId
}

/**
 * Extract interaction information from graph execution results.
 *
 * @param graphResult Result object from graph execution
 * @returns Interactions with node names, dependencies, and messages
 *   `[{node_name: str, dependencies: list[str], messages: list[str]}]`
 */
export function extractGraphInteractions(graphResult: GraphResultLike): GraphInteraction[] {
  const messageInfo: GraphInteraction[] = []
  const executionOrder = graphResult.execution_order ?? graphResult.executionOrder ?? []
  for (const node of executionOrder) {
    // Skip nodes without results
    if (node.result === null || node.result === undefined) {
      continue
    }
    // Skip if result doesn't have the expected structure
    const outer = node.result as { result?: { message?: { content?: { text?: unknown }[] } } }
    if (
      typeof outer !== 'object' ||
      outer === null ||
      !('result' in outer) ||
      typeof outer.result !== 'object' ||
      outer.result === null ||
      !('message' in outer.result)
    ) {
      continue
    }

    const nodeName = nodeId(node)
    const nodeMessages = (outer.result.message?.content ?? []).map((m) => m.text)
    const dependencies = (node.dependencies ?? []).map((n) => nodeId(n))
    messageInfo.push({ node_name: nodeName, dependencies, messages: nodeMessages })
  }
  return messageInfo
}
