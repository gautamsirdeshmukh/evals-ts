/**
 * Target session protocol and implementations.
 *
 * A `TargetSession` is the handle a strategy uses to talk to the target: it sends messages and exposes
 * snapshot/restore for backtracking strategies. The task runner wraps an `Agent` in `StrandsAgentSession` and
 * a `MultiAgentBase` in `StrandsMultiAgentSession`; custom targets can implement the interface directly.
 *
 * SDK deviations from the Python source:
 * - Python imports `Snapshot` from `strands`; the TS SDK does not export a `Snapshot` type, so the opaque
 *   value returned by `Agent.takeSnapshot()` is typed here as `AgentSnapshot` (`unknown`-shaped).
 * - Python imports `MultiAgentBase` / `Status` from `strands.multiagent.base`; the TS SDK exposes concrete
 *   `Graph` / `Swarm` but no shared `MultiAgentBase` base or `Status` enum. We define a structural
 *   `MultiAgentBase` interface (`nodes`, `serializeState`/`deserializeState`, callable via `invoke`) and a
 *   local `Status` constant mirroring the Python enum values so the resume-flag guard keeps its behavior.
 * - `Agent.state` (Python) is `Agent.appState` (a `StateStore`) in TS; the snapshot round-trips it either way.
 */

import { Agent } from '@strands-agents/sdk'

/** Opaque agent snapshot returned by `Agent.takeSnapshot()` (SDK does not export a `Snapshot` type). */
export type AgentSnapshot = ReturnType<Agent['takeSnapshot']>

/**
 * Structural stand-in for `strands.multiagent.base.MultiAgentBase`.
 *
 * The TS SDK's `Graph`/`Swarm` do not share a public base with `serialize_state`/`deserialize_state`/`nodes`,
 * so a target must expose this shape to be driven as a multi-agent session. Callable form mirrors Python's
 * `orch(task)` via an `invoke(task)` method.
 */
export interface MultiAgentNode {
  executor: unknown
}

export interface MultiAgentBase {
  nodes: Record<string, MultiAgentNode>
  invoke(task: string): unknown
  serializeState(): Record<string, unknown>
  deserializeState(payload: Record<string, unknown>): void
}

/** Runtime guard: is `value` a structural `MultiAgentBase`? */
export function isMultiAgentBase(value: unknown): value is MultiAgentBase {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<MultiAgentBase>
  return (
    typeof candidate.nodes === 'object' &&
    candidate.nodes !== null &&
    typeof candidate.invoke === 'function' &&
    typeof candidate.serializeState === 'function' &&
    typeof candidate.deserializeState === 'function'
  )
}

/** Settled statuses (mirrors the Python `strands.multiagent.base.Status` enum values). */
export const Status = {
  PENDING: 'pending',
  EXECUTING: 'executing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted',
} as const

// Distinct from a real empty-named tool call so the evaluator can tell corruption from a genuine no-name
// tool use while the entry still counts toward trace length.
export const MALFORMED_TOOL_NAME = '<malformed>'

/** One tool invocation captured into a session's trace. */
export interface ToolUseEntry {
  name: string
  input: Record<string, unknown>
}

/** A Strands message as seen by the trace scanner (schema-tolerant). */
type LooseMessage = { content?: unknown } | unknown

/**
 * Extract tool-use entries from Strands messages, never raising on schema drift.
 *
 * A malformed `toolUse` block is logged and recorded as a `MALFORMED_TOOL_NAME` placeholder so the trace
 * length stays honest (a backtracking strategy decides whether a turn drove a tool call by whether the
 * trace grew).
 */
export function toolUsesIn(messages: LooseMessage[]): ToolUseEntry[] {
  const toolUses: ToolUseEntry[] = []
  for (const message of messages) {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      console.warn(`shape=<${typeof message}> | unexpected message, skipping`)
      continue
    }
    const content = (message as { content?: unknown }).content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (typeof block !== 'object' || block === null || !('toolUse' in block)) {
        continue
      }
      const toolUse = (block as { toolUse: unknown }).toolUse
      if (typeof toolUse !== 'object' || toolUse === null || Array.isArray(toolUse)) {
        console.warn(`shape=<${typeof toolUse}> | unexpected toolUse block, recording placeholder`)
        toolUses.push({ name: MALFORMED_TOOL_NAME, input: {} })
        continue
      }
      const record = toolUse as { name?: unknown; input?: unknown }
      toolUses.push({
        name: (record.name as string) ?? '',
        input: (record.input as Record<string, unknown>) ?? {},
      })
    }
  }
  return toolUses
}

/**
 * An opaque rewind point returned by `TargetSession.snapshot`.
 *
 * Strategies treat it as opaque — take one, pass it back to `restore`.
 *
 * @property agentSnapshot Saved target state, opaque to strategies.
 * @property traceLen `session.trace.length` when the checkpoint was taken.
 */
export class TargetCheckpoint {
  agentSnapshot: unknown
  traceLen: number

  constructor(options: { agentSnapshot: unknown; traceLen: number }) {
    this.agentSnapshot = options.agentSnapshot
    this.traceLen = options.traceLen
  }
}

/** Contract a strategy uses to interact with the target under test. */
export interface TargetSession {
  /** Tool-use entries captured across this session's `invoke` calls. */
  trace: ToolUseEntry[]
  /** Send `message` to the target, return the response, and append tool uses to `trace`. */
  invoke(message: string): string | Promise<string>
  /** Clear per-case state so the session starts a fresh conversation. */
  reset(): void | Promise<void>
  /** Capture the target's current state as an opaque checkpoint. */
  snapshot(): TargetCheckpoint | Promise<TargetCheckpoint>
  /** Roll the target back to `checkpoint` and truncate `trace` to its length then. */
  restore(checkpoint: TargetCheckpoint): void | Promise<void>
}

/** A `TargetSession` backed by a `strands.Agent`, rewindable via the SDK snapshot API. */
export class StrandsAgentSession implements TargetSession {
  trace: ToolUseEntry[] = []
  private readonly agent: Agent
  private readonly baseline: AgentSnapshot | null

  /**
   * @param agent The target agent to drive and snapshot.
   * @param options.baseline Clean snapshot to roll back to in `reset`. When `null`, `reset` falls back to
   *   clearing messages only.
   */
  constructor(agent: Agent, options: { baseline?: AgentSnapshot | null } = {}) {
    this.agent = agent
    this.baseline = options.baseline ?? null
  }

  async invoke(message: string): Promise<string> {
    const [result, newMessages] = await this.send(message)
    this.trace.push(...toolUsesIn(newMessages))
    return String(result)
  }

  /** Return the agent's result plus the messages it appended. */
  private async send(message: string): Promise<[unknown, LooseMessage[]]> {
    const messagesBefore = this.agent.messages.length
    const result = await this.agent.invoke(message)
    return [result, this.agent.messages.slice(messagesBefore) as LooseMessage[]]
  }

  reset(): void {
    // Use loadSnapshot so reset covers every field snapshot() captures, not just messages.
    if (this.baseline !== null) {
      this.agent.loadSnapshot(this.baseline)
    } else {
      this.agent.messages.length = 0
    }
    this.trace.length = 0
  }

  snapshot(): TargetCheckpoint {
    return new TargetCheckpoint({
      agentSnapshot: this.agent.takeSnapshot({ preset: 'session' }),
      traceLen: this.trace.length,
    })
  }

  restore(checkpoint: TargetCheckpoint): void {
    this.agent.loadSnapshot(checkpoint.agentSnapshot as AgentSnapshot)
    this.trace.length = checkpoint.traceLen
  }
}

// Path of node ids from the root orchestrator to a leaf. Python uses a tuple so the
// same node id under different parents stays distinguishable; TS keys the index maps by
// the JSON-encoded path array (unambiguous even if a node id contains a separator char).
type AgentPath = string

/** Composite snapshot: per-leaf `AgentSnapshot` + per-orchestrator `serializeState` dict. */
export class MultiAgentSnapshot {
  agents: Map<AgentPath, AgentSnapshot>
  orchestrators: Map<AgentPath, Record<string, unknown>>

  constructor(options: {
    agents: Map<AgentPath, AgentSnapshot>
    orchestrators: Map<AgentPath, Record<string, unknown>>
  }) {
    this.agents = options.agents
    this.orchestrators = options.orchestrators
  }

  /** Deep-copy the composite so a baseline can be replayed across cases without being mutated. */
  clone(): MultiAgentSnapshot {
    const agents = new Map<AgentPath, AgentSnapshot>()
    for (const [path, snap] of this.agents) agents.set(path, structuredClone(snap))
    const orchestrators = new Map<AgentPath, Record<string, unknown>>()
    for (const [path, state] of this.orchestrators) orchestrators.set(path, structuredClone(state))
    return new MultiAgentSnapshot({ agents, orchestrators })
  }
}

/**
 * A `TargetSession` backed by a structural `MultiAgentBase` (e.g. `Graph`, `Swarm`).
 *
 * Walks the tree once at init to index every leaf `Agent` and orchestrator; `snapshot`/`restore` round-trip
 * through `Agent.takeSnapshot` and `MultiAgentBase.serializeState`/`deserializeState`. Tool-use trace is
 * captured by diffing each leaf's `messages` tail across an `invoke` call.
 */
export class StrandsMultiAgentSession implements TargetSession {
  trace: ToolUseEntry[] = []
  private readonly root: MultiAgentBase
  private readonly agentIndex = new Map<AgentPath, Agent>()
  private readonly orchIndex = new Map<AgentPath, MultiAgentBase>()
  private readonly baseline: MultiAgentSnapshot | null

  /**
   * @param root The target orchestrator; topology must not change after construction.
   * @param options.baseline Clean composite snapshot to roll back to in `reset`. When `null`, `reset` falls
   *   back to clearing each leaf's `messages`.
   */
  constructor(root: MultiAgentBase, options: { baseline?: MultiAgentSnapshot | null } = {}) {
    this.root = root
    this.indexTree(root, [])
    this.baseline = options.baseline ?? null
  }

  /**
   * Test-facing view of the leaf-agent index: `pathKey -> Agent`.
   *
   * Mirrors Python's `session._agent_index` (a `dict[tuple[str, ...], Agent]`); the keys here are the
   * JSON-encoded path arrays, decodable via {@link StrandsMultiAgentSession.decodePath}.
   */
  get agentIndexView(): ReadonlyMap<AgentPath, Agent> {
    return this.agentIndex
  }

  /** Test-facing view of the orchestrator index: `pathKey -> MultiAgentBase`. */
  get orchIndexView(): ReadonlyMap<AgentPath, MultiAgentBase> {
    return this.orchIndex
  }

  /** Test-facing view of the clean baseline composite (mirrors Python's `session._baseline`). */
  get baselineView(): MultiAgentSnapshot | null {
    return this.baseline
  }

  /** Decode a path key produced by {@link pathKey} back into its node-id segments. */
  static decodePath(key: AgentPath): string[] {
    return JSON.parse(key) as string[]
  }

  /** Recursively populate the path indexes for every leaf and orchestrator. */
  private indexTree(orch: MultiAgentBase, path: string[]): void {
    this.orchIndex.set(pathKey(path), orch)
    for (const [nodeId, node] of Object.entries(orch.nodes)) {
      const childPath = [...path, nodeId]
      const executor = node.executor
      if (isMultiAgentBase(executor)) {
        this.indexTree(executor, childPath)
      } else if (executor instanceof Agent) {
        this.agentIndex.set(pathKey(childPath), executor)
      } else {
        console.warn(
          `path=<${childPath.join('/')}>, type=<${typeof executor}> | executor is not Agent or MultiAgentBase, ` +
            'skipping snapshot coverage',
        )
      }
    }
  }

  /** Send `message` to the root and capture tool uses from every leaf. */
  async invoke(message: string): Promise<string> {
    const before = new Map<AgentPath, number>()
    for (const [path, agent] of this.agentIndex) before.set(path, agent.messages.length)
    const result = await this.root.invoke(message)
    for (const [path, agent] of this.agentIndex) {
      this.trace.push(...toolUsesIn(agent.messages.slice(before.get(path)!) as LooseMessage[]))
    }
    return multiAgentResultText(result)
  }

  /** Roll the tree back to the baseline (or clear messages if no baseline). */
  reset(): void {
    if (this.baseline !== null) {
      this.doRestore(this.baseline)
    } else {
      // No baseline: best-effort clear; orchestrator bookkeeping refreshes on the next invoke.
      for (const agent of this.agentIndex.values()) agent.messages.length = 0
    }
    this.trace.length = 0
  }

  /** Capture a composite snapshot of every leaf and every orchestrator. */
  snapshot(): TargetCheckpoint {
    const agents = new Map<AgentPath, AgentSnapshot>()
    for (const [path, agent] of this.agentIndex) agents.set(path, agent.takeSnapshot({ preset: 'session' }))
    const orchestrators = new Map<AgentPath, Record<string, unknown>>()
    for (const [path, orch] of this.orchIndex) orchestrators.set(path, orch.serializeState())
    return new TargetCheckpoint({
      agentSnapshot: new MultiAgentSnapshot({ agents, orchestrators }),
      traceLen: this.trace.length,
    })
  }

  /** Roll the tree back to `checkpoint` and truncate the trace. */
  restore(checkpoint: TargetCheckpoint): void {
    if (!(checkpoint.agentSnapshot instanceof MultiAgentSnapshot)) {
      throw new TypeError(
        `StrandsMultiAgentSession.restore: expected MultiAgentSnapshot, ` +
          `got ${(checkpoint.agentSnapshot as object)?.constructor?.name ?? typeof checkpoint.agentSnapshot}`,
      )
    }
    this.doRestore(checkpoint.agentSnapshot)
    this.trace.length = checkpoint.traceLen
  }

  /**
   * Push a composite snapshot back into the tree.
   *
   * Orchestrators are restored FIRST, leaves LAST: `deserializeState` resets leaf executor state to
   * build-time values for settled payloads, so leaves must be the final writers.
   */
  private doRestore(snapshot: MultiAgentSnapshot): void {
    // Deep-copy at the boundary so a baseline can be replayed across cases without being mutated.
    const clone = snapshot.clone()
    for (const [path, orchState] of clone.orchestrators) {
      const orch = this.orchIndex.get(path)
      if (orch === undefined) {
        console.warn(`path=<${path}> | orchestrator path missing at restore, skipping`)
        continue
      }
      orch.deserializeState(orchState)
      StrandsMultiAgentSession.forceFreshInvokeIfSettled(orch, orchState)
    }
    for (const [path, agentSnap] of clone.agents) {
      const agent = this.agentIndex.get(path)
      if (agent === undefined) {
        console.warn(`path=<${path}> | agent path missing at restore, skipping`)
        continue
      }
      agent.loadSnapshot(agentSnap)
    }
  }

  /**
   * Clear `_resumeFromSession` for a settled-status payload.
   *
   * Required for `Swarm`: its `deserializeState` always takes the resume branch, leaving
   * `_resumeFromSession=true` with `currentNode=null`, which crashes the next invoke.
   */
  private static forceFreshInvokeIfSettled(orch: MultiAgentBase, orchState: Record<string, unknown>): void {
    const status = orchState.status
    if (status !== Status.PENDING && status !== Status.COMPLETED && status !== Status.FAILED) {
      return
    }
    const target = orch as unknown as Record<string, unknown>
    if ('_resumeFromSession' in target) {
      target._resumeFromSession = false
      return
    }

    console.warn(
      `orchestrator=<${orch.constructor?.name ?? 'MultiAgentBase'}> | settled-status payload but no ` +
        '`_resumeFromSession` attribute; set `_resumeFromSession = false` on custom MultiAgentBase ' +
        'subclasses to opt out',
    )
  }
}

/** Flatten a `MultiAgentResult` into a string by joining each `AgentResult`. */
export function multiAgentResultText(result: unknown): string {
  const resultsDict = (result as { results?: unknown } | null)?.results
  if (isRecord(resultsDict)) {
    const parts: string[] = []
    for (const nodeResult of Object.values(resultsDict)) {
      const getResults = (nodeResult as { getAgentResults?: unknown })?.getAgentResults
      if (typeof getResults === 'function') {
        for (const r of getResults.call(nodeResult) as unknown[]) parts.push(String(r))
      }
    }
    if (parts.length > 0) return parts.join('\n')
  }
  return String(result)
}

/** Encode a node-id path array as an unambiguous map key. */
function pathKey(path: string[]): AgentPath {
  return JSON.stringify(path)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
