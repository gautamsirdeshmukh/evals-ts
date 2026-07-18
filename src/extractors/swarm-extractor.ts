/**
 * Extract handoff and interaction information from swarm execution results.
 *
 * Mirrors the Python `strands_evals.extractors.swarm_extractor` module. The input is a
 * `SwarmResult`-like object from a Strands swarm execution; it is typed loosely here because the
 * TypeScript SDK does not export the `SwarmResult`/`MultiAgentResult` result types, and the
 * extractor only reads a small duck-typed slice of it.
 */

/** A per-node swarm result, exposing its message, metrics, and tool metrics. */
interface SwarmNodeResult {
  result?: unknown
}

/** A `SwarmResult`-like object exposing per-node results keyed by node name. */
interface SwarmResultLike {
  results?: Record<string, SwarmNodeResult>
}

/** An extracted handoff: the source node, the target node (or null), and the messages. */
export interface SwarmHandoff {
  from: string
  to: string | null
  messages: unknown[]
}

/** An extracted swarm interaction: node name, its messages, and its dependencies. */
export interface SwarmInteraction {
  node_name: string
  messages: unknown[]
  dependencies?: string[]
}

/**
 * Extract handoff information from swarm execution results.
 *
 * @param swarmResult Result object from swarm execution
 * @returns Handoff information with from/to agents and output messages
 *   `[{from: str, to: str, messages: list[str]}, ...]`
 */
export function extractSwarmHandoffs(swarmResult: SwarmResultLike): SwarmHandoff[] {
  const handOffInfo: SwarmHandoff[] = []
  for (const [nodeName, nodeInfo] of Object.entries(swarmResult.results ?? {})) {
    const result = nodeInfo.result as {
      message?: { content?: { text?: unknown }[] }
      metrics?: { tool_metrics?: Record<string, { tool?: { input?: { agent_name?: string } } }> }
    }
    // Skip nodes whose result is an Exception or a nested MultiAgentResult. The TypeScript SDK does
    // not export those types; the extractor is only ever handed leaf agent results in practice, so
    // this guards against a missing message/metrics shape instead.
    if (result instanceof Error || typeof result !== 'object' || result === null || !('message' in result)) {
      continue
    }
    const messages = (result.message?.content ?? []).map((m) => m.text)
    let added = false
    for (const [toolName, toolInfo] of Object.entries(result.metrics?.tool_metrics ?? {})) {
      if (toolName === 'handoff_to_agent') {
        handOffInfo.push({ from: nodeName, to: toolInfo.tool?.input?.agent_name ?? null, messages })
        added = true
      }
    }
    if (!added) {
      handOffInfo.push({ from: nodeName, to: null, messages })
    }
  }

  return handOffInfo
}

/**
 * Convert handoff information to interaction format for evaluation.
 *
 * @param handoffsInfo List of handoff information from extractSwarmHandoffs
 * @returns Interactions with node names, messages, and dependencies
 *   `[{node_name: str, messages: list[str], dependencies: list[str]}, ...]`
 */
export function extractSwarmInteractionsFromHandoffs(handoffsInfo: SwarmHandoff[]): SwarmInteraction[] {
  const dependencies: Record<string, string[]> = {}
  const interactions: SwarmInteraction[] = []
  for (const handoff of handoffsInfo) {
    const to = handoff.to as string
    if (!(to in dependencies)) {
      dependencies[to] = []
    }
    dependencies[to]!.push(handoff.from)
    interactions.push({ node_name: handoff.from, messages: handoff.messages })
  }
  for (const i of interactions) {
    const nodeName = i.node_name
    if (!(nodeName in dependencies)) {
      dependencies[nodeName] = []
    }

    i.dependencies = dependencies[nodeName]!
  }

  return interactions
}

/**
 * Extract interactions from swarm execution results.
 *
 * @param swarmResult Result object from swarm execution
 * @returns Interactions with node names, messages, and dependencies
 *   `[{node_name: str, messages: list[str], dependencies: list[str]}, ...]`
 */
export function extractSwarmInteractions(swarmResult: SwarmResultLike): SwarmInteraction[] {
  const handoffInfo = extractSwarmHandoffs(swarmResult)
  return extractSwarmInteractionsFromHandoffs(handoffInfo)
}
