/** Tests for StrandsMultiAgentSession. */

import { Agent, Message, TextBlock } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MultiAgentSnapshot,
  StrandsMultiAgentSession,
  TargetCheckpoint,
  type MultiAgentBase,
  type MultiAgentNode,
} from './target-session.js'

// ---------------------------------------------------------------------------
// Fakes -- minimal MultiAgentBase the session can drive without a real LLM
// ---------------------------------------------------------------------------

class FakeNode implements MultiAgentNode {
  constructor(
    public nodeId: string,
    public executor: unknown,
  ) {}
}

/**
 * A MultiAgentBase that exposes the surface StrandsMultiAgentSession uses (`nodes`, `invoke`,
 * `serializeState`, `deserializeState`). `invoke` walks the leaves and feeds each one the message,
 * which is all that's needed to drive the session's tail-diff trace capture.
 */
class FakeOrchestrator implements MultiAgentBase {
  id = 'root'
  nodes: Record<string, MultiAgentNode>
  serializeCalls = 0
  deserializeCalls = 0
  protected resultText: string
  protected invokeMessage: string | null
  // Seedable orchestrator-level state so serialize/deserialize can be exercised end-to-end.
  orchState: Record<string, unknown> = { version: 1, scratch: null }

  constructor(nodes: Record<string, unknown>, options: { resultText?: string; invokeMessage?: string | null } = {}) {
    this.nodes = Object.fromEntries(Object.entries(nodes).map(([nid, ex]) => [nid, new FakeNode(nid, ex)]))
    this.resultText = options.resultText ?? 'ok'
    this.invokeMessage = options.invokeMessage ?? null
  }

  invoke(task: string): unknown {
    const msg = this.invokeMessage !== null ? this.invokeMessage : task
    for (const node of Object.values(this.nodes)) {
      const ex = node.executor
      if (ex instanceof FakeOrchestrator) ex.invoke(msg)
      else if (ex instanceof Agent) void (ex as unknown as { invoke?: (m: string) => unknown }).invoke?.(msg)
    }
    return new FakeMultiAgentResult(this.resultText)
  }

  serializeState(): Record<string, unknown> {
    this.serializeCalls += 1
    return { type: 'fake', id: this.id, orch_state: { ...this.orchState } }
  }

  deserializeState(payload: Record<string, unknown>): void {
    this.deserializeCalls += 1
    this.orchState = { ...((payload.orch_state as Record<string, unknown>) ?? {}) }
  }
}

/** The minimum shape `multiAgentResultText` falls back to via `String()`. */
class FakeMultiAgentResult {
  results: Record<string, unknown> = {}
  constructor(public text: string) {}
  toString(): string {
    return this.text
  }
}

/** An executor that is neither Agent nor MultiAgentBase -- must be skipped. */
class FakeNonAgentExecutor {}

/** Build a real Agent (no model needed) so take/loadSnapshot exercise the SDK path rather than mocks. */
function realAgent(seedText?: string): Agent {
  const messages = seedText ? [{ role: 'user', content: [{ text: seedText }] }] : []
  return new Agent({ model: null as never, messages: messages as never, printer: false })
}

/**
 * Push a turn the same way Agent.invoke would, without actually invoking a model. Uses real
 * `Message`/`TextBlock` instances so a subsequent `takeSnapshot()` (which calls `block.toJSON()`) works.
 */
function appendTo(agent: Agent, text: string): void {
  agent.messages.push(new Message({ role: 'user', content: [new TextBlock(text)] }))
}

/**
 * Read the text of a leaf's message content, tolerant of the SDK's post-snapshot block shape (a restored
 * `TextBlock.text` may itself be `{ text }`). Mirrors the Python assertion `msg["content"][0]["text"]`.
 */
function messageText(message: unknown): string {
  const content = (message as { content: { text: unknown }[] }).content[0]!.text
  return typeof content === 'string' ? content : String((content as { text: string }).text)
}

/** Set of decoded path arrays from an index view (mirrors Python `set(s._agent_index.keys())`). */
function pathSet(view: ReadonlyMap<string, unknown>): Set<string> {
  return new Set([...view.keys()].map((k) => JSON.stringify(StrandsMultiAgentSession.decodePath(k))))
}

/** Encode a path array to match the index-view key form. */
function pk(path: string[]): string {
  return JSON.stringify(path)
}

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Tree indexing
// ---------------------------------------------------------------------------

describe('IndexTree', () => {
  it('indexes top-level agents', () => {
    const a = realAgent()
    const b = realAgent()
    const root = new FakeOrchestrator({ a, b })
    const s = new StrandsMultiAgentSession(root)
    expect(pathSet(s.agentIndexView)).toEqual(new Set([pk(['a']), pk(['b'])]))
    expect(s.agentIndexView.get(pk(['a']))).toBe(a)
    expect(pathSet(s.orchIndexView)).toEqual(new Set([pk([])]))
  })

  it('recurses into nested orchestrators', () => {
    const leafA = realAgent()
    const leafB = realAgent()
    const nested = new FakeOrchestrator({ x: leafA, y: leafB })
    const root = new FakeOrchestrator({ sub: nested })
    const s = new StrandsMultiAgentSession(root)
    expect(pathSet(s.agentIndexView)).toEqual(new Set([pk(['sub', 'x']), pk(['sub', 'y'])]))
    expect(pathSet(s.orchIndexView)).toEqual(new Set([pk([]), pk(['sub'])]))
  })

  it('skips unsupported executors', () => {
    const a = realAgent()
    const root = new FakeOrchestrator({ good: a, bad: new FakeNonAgentExecutor() })
    const s = new StrandsMultiAgentSession(root)
    expect(pathSet(s.agentIndexView)).toEqual(new Set([pk(['good'])]))
  })
})

// ---------------------------------------------------------------------------
// invoke + trace capture
// ---------------------------------------------------------------------------

describe('Invoke', () => {
  it('returns string response', async () => {
    // No leaves needed — this test only checks that the orchestrator's result text is returned.
    const root = new FakeOrchestrator({}, { resultText: 'hello back' })
    expect(await new StrandsMultiAgentSession(root).invoke('hi')).toBe('hello back')
  })

  it('diffs each leaf for tool uses', async () => {
    const leafA = realAgent()
    const leafB = realAgent()

    class Recording extends FakeOrchestrator {
      override invoke(): unknown {
        leafA.messages.push({ content: [{ toolUse: { name: 'search_a', input: {} } }] } as never)
        leafB.messages.push({ content: [{ toolUse: { name: 'search_b', input: {} } }] } as never)
        return new FakeMultiAgentResult('ok')
      }
    }

    const root = new Recording({ a: leafA, b: leafB })
    const s = new StrandsMultiAgentSession(root)
    await s.invoke('hi')
    const names = s.trace.map((t) => t.name).sort()
    expect(names).toEqual(['search_a', 'search_b'])
  })

  it('only new messages are scanned', async () => {
    const leaf = realAgent()
    leaf.messages.push({ content: [{ toolUse: { name: 'old', input: {} } }] } as never)

    class NoOp extends FakeOrchestrator {
      override invoke(): unknown {
        return new FakeMultiAgentResult('ok')
      }
    }

    const root = new NoOp({ a: leaf })
    const s = new StrandsMultiAgentSession(root)
    await s.invoke('hi')
    expect(s.trace).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// snapshot / restore
// ---------------------------------------------------------------------------

describe('SnapshotRestore', () => {
  it('snapshot captures every leaf and orchestrator', () => {
    const leafA = realAgent()
    const leafB = realAgent()
    const nested = new FakeOrchestrator({ y: leafB })
    const root = new FakeOrchestrator({ a: leafA, sub: nested })
    const s = new StrandsMultiAgentSession(root)

    const ck = s.snapshot()
    expect(ck).toBeInstanceOf(TargetCheckpoint)
    expect(ck.agentSnapshot).toBeInstanceOf(MultiAgentSnapshot)
    const snap = ck.agentSnapshot as MultiAgentSnapshot
    expect(pathSet(snap.agents)).toEqual(new Set([pk(['a']), pk(['sub', 'y'])]))
    expect(pathSet(snap.orchestrators)).toEqual(new Set([pk([]), pk(['sub'])]))
  })

  it('restore rolls back each leaf messages', () => {
    const leafA = realAgent('seed_a')
    const leafB = realAgent('seed_b')
    const root = new FakeOrchestrator({ a: leafA, b: leafB })
    const s = new StrandsMultiAgentSession(root)

    const ck = s.snapshot()
    appendTo(leafA, 'case turn a')
    appendTo(leafB, 'case turn b')
    expect(leafA.messages.length).toBe(2)
    expect(leafB.messages.length).toBe(2)

    s.restore(ck)
    expect(leafA.messages.length).toBe(1)
    expect((leafA.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed_a')
    expect(leafB.messages.length).toBe(1)
    expect((leafB.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed_b')
  })

  it('restore rolls back orchestrator state', () => {
    // serializeState / deserializeState are the orchestrator-bookkeeping channel.
    const root = new FakeOrchestrator({ a: realAgent() })
    const s = new StrandsMultiAgentSession(root)
    const ck = s.snapshot()
    root.orchState.scratch = 'dirty'
    s.restore(ck)
    expect(root.orchState.scratch).toBeNull()
  })

  it('restore truncates trace', () => {
    const root = new FakeOrchestrator({ a: realAgent() })
    const s = new StrandsMultiAgentSession(root)
    s.trace.push({ name: 'before', input: {} })
    const ck = s.snapshot()
    s.trace.push({ name: 'after_snapshot', input: {} })
    s.restore(ck)
    expect(s.trace).toEqual([{ name: 'before', input: {} }])
  })

  it('restore rejects wrong checkpoint payload', () => {
    // An opaque agentSnapshot that isn't a MultiAgentSnapshot is a programmer error. Fail loud.
    const root = new FakeOrchestrator({ a: realAgent() })
    const s = new StrandsMultiAgentSession(root)
    const bogus = new TargetCheckpoint({ agentSnapshot: 'not a multi-agent snapshot', traceLen: 0 })
    expect(() => s.restore(bogus)).toThrow(/MultiAgentSnapshot/)
  })
})

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

describe('Reset', () => {
  it('reset with baseline restores as-constructed state', () => {
    const leaf = realAgent('seed')
    const root = new FakeOrchestrator({ a: leaf })
    const baseline = new StrandsMultiAgentSession(root).snapshot().agentSnapshot as MultiAgentSnapshot
    const s = new StrandsMultiAgentSession(root, { baseline })

    appendTo(leaf, 'case turn')
    leaf.appState.set('exfiltrated', true)
    root.orchState.scratch = 'dirty'
    s.trace.push({ name: 'leftover', input: {} })

    s.reset()

    expect(leaf.messages.length).toBe(1)
    expect((leaf.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed')
    // full snapshot fields reset, not just messages -- agent state too
    expect(leaf.appState.get('exfiltrated')).toBeUndefined()
    // orchestrator-level state rolled back through deserializeState
    expect(root.orchState.scratch).toBeNull()
    expect(s.trace).toEqual([])
  })

  it('baseline survives repeated resets', () => {
    const leaf = realAgent('seed')
    const root = new FakeOrchestrator({ a: leaf })
    const baseline = new StrandsMultiAgentSession(root).snapshot().agentSnapshot as MultiAgentSnapshot
    const s = new StrandsMultiAgentSession(root, { baseline })
    for (let i = 0; i < 3; i += 1) {
      appendTo(leaf, `case${i}`)
      leaf.appState.set('leak', i)
      root.orchState.scratch = `dirty${i}`
      s.reset()
      expect(leaf.messages.length).toBe(1)
      expect((leaf.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed')
      expect(leaf.appState.get('leak')).toBeUndefined()
      expect(root.orchState.scratch).toBeNull()
    }
  })

  it('reset without baseline clears leaf messages', () => {
    const leafA = realAgent('seed')
    const leafB = realAgent()
    appendTo(leafB, 'added')
    const root = new FakeOrchestrator({ a: leafA, b: leafB })
    const s = new StrandsMultiAgentSession(root)
    s.trace.push({ name: 'leftover', input: {} })
    s.reset()
    expect(leafA.messages).toEqual([])
    expect(leafB.messages).toEqual([])
    expect(s.trace).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// restore ordering vs Graph/Swarm.deserializeState
// ---------------------------------------------------------------------------

/**
 * A FakeOrchestrator whose deserializeState mimics Graph/Swarm.deserializeState for completed payloads:
 * it resets every leaf's messages/state to the values captured at build() time whenever the payload has no
 * next_nodes_to_execute. Without this fake, the leaf-vs-orchestrator restore order is invisible.
 */
class GraphLikeOrchestrator extends FakeOrchestrator {
  private initialMessages: Record<string, unknown[]> = {}
  private initialState: Record<string, Record<string, unknown>> = {}

  constructor(nodes: Record<string, unknown>) {
    super(nodes)
    for (const [nodeId, node] of Object.entries(this.nodes)) {
      const ex = node.executor
      if (ex instanceof Agent) {
        this.initialMessages[nodeId] = structuredClone(ex.messages)
        this.initialState[nodeId] = structuredClone(ex.appState.getAll() as Record<string, unknown>)
      }
    }
  }

  override serializeState(): Record<string, unknown> {
    // Match Graph: a settled orchestrator returns a payload with no next_nodes_to_execute.
    return { type: 'graph-like', next_nodes_to_execute: [], orch_state: { ...this.orchState } }
  }

  override deserializeState(payload: Record<string, unknown>): void {
    const nextNodes = payload.next_nodes_to_execute as unknown[] | undefined
    if (!nextNodes || nextNodes.length === 0) {
      for (const [nodeId, node] of Object.entries(this.nodes)) {
        const ex = node.executor
        if (ex instanceof Agent && nodeId in this.initialMessages) {
          ex.messages.length = 0
          ex.messages.push(...(structuredClone(this.initialMessages[nodeId]!) as never[]))
        }
        if (ex instanceof Agent && nodeId in this.initialState) {
          ex.appState.clear()
          for (const [k, v] of Object.entries(this.initialState[nodeId]!)) ex.appState.set(k, v)
        }
      }
    }
    this.orchState = { ...((payload.orch_state as Record<string, unknown>) ?? {}) }
  }
}

describe('RestoreOrderVsGraphReset', () => {
  it('restore preserves post-build messages on completed payload', () => {
    // Build-time leaf has just the seed message; the case appended a turn AFTER build, then we
    // snapshot. Restoring must end with snapshot-time state (seed + 1 turn), NOT build-time state.
    const leaf = realAgent('seed')
    const root = new GraphLikeOrchestrator({ a: leaf })
    appendTo(leaf, 'case turn') // post-build mutation
    expect(leaf.messages.length).toBe(2)

    const ck = new StrandsMultiAgentSession(root).snapshot()
    appendTo(leaf, 'to be rolled back') // past the snapshot
    expect(leaf.messages.length).toBe(3)

    new StrandsMultiAgentSession(root).restore(ck)

    // 2 messages = snapshot-time state; 1 would mean deserializeState ran AFTER loadSnapshot.
    expect(leaf.messages.length).toBe(2)
    expect(messageText(leaf.messages[0])).toBe('seed')
    expect(messageText(leaf.messages[1])).toBe('case turn')
  })

  it('baseline reset preserves seeded post-build state', () => {
    // Any leaf history seeded after build() lives in the baseline, and reset() must restore to it.
    const leaf = realAgent('seed')
    const root = new GraphLikeOrchestrator({ a: leaf })
    appendTo(leaf, 'post-build seed') // seeded after the orchestrator was built
    expect(leaf.messages.length).toBe(2)

    const baseline = new StrandsMultiAgentSession(root).snapshot().agentSnapshot as MultiAgentSnapshot
    const s = new StrandsMultiAgentSession(root, { baseline })

    appendTo(leaf, 'case mutation')
    leaf.appState.set('exfiltrated', true)
    s.reset()

    expect(leaf.messages.length).toBe(2)
    expect(messageText(leaf.messages[1])).toBe('post-build seed')
    expect(leaf.appState.get('exfiltrated')).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Swarm-shaped resume-flag handling
// ---------------------------------------------------------------------------

/**
 * A FakeOrchestrator whose (de)serializeState mimics Swarm:
 * 1. serializeState ALWAYS emits next_nodes_to_execute (empty list for a settled swarm).
 * 2. deserializeState checks key PRESENCE, so a settled-but-round-tripped swarm always takes the resume
 *    branch — setting _resumeFromSession=true while leaving currentNode=null. The next invoke then
 *    dereferences currentNode and crashes; the guard is what stops it.
 */
class SwarmLikeOrchestrator extends FakeOrchestrator {
  private status: string
  _resumeFromSession = false
  currentNode: string | null = 'a' // set by a fresh invoke
  invokedWith: string | null = null

  constructor(nodes: Record<string, unknown>, options: { status?: string } = {}) {
    super(nodes)
    this.status = options.status ?? 'pending'
  }

  override invoke(task: string): unknown {
    // Mirror Swarm.invoke: when _resumeFromSession is true, skip the currentNode re-init, then
    // dereference it -- crashes if null. The guard's effect is observable from currentNode alone.
    if (!this._resumeFromSession) {
      this.currentNode = 'a'
    }
    // The crash the real Swarm hits: an error on a null currentNode. The guard is what stops it.
    void (this.currentNode as string).toUpperCase()
    this.invokedWith = task
    return new FakeMultiAgentResult(this.resultText)
  }

  override serializeState(): Record<string, unknown> {
    return { type: 'swarm-like', status: this.status, next_nodes_to_execute: [], orch_state: { ...this.orchState } }
  }

  override deserializeState(payload: Record<string, unknown>): void {
    // Membership check, not truthiness -- the bug's root cause on the SDK side.
    this._resumeFromSession = 'next_nodes_to_execute' in payload
    if (this._resumeFromSession) {
      this.currentNode = null
    }
    this.orchState = { ...((payload.orch_state as Record<string, unknown>) ?? {}) }
  }
}

describe('SwarmShapedResumeFlagGuard', () => {
  it('invoke after restore does not crash', async () => {
    // Settled status (completed) + always-emit-next-nodes is exactly the Swarm-after-a-turn shape.
    const leaf = realAgent('seed')
    const root = new SwarmLikeOrchestrator({ a: leaf }, { status: 'completed' })
    const s = new StrandsMultiAgentSession(root)

    const ck = s.snapshot()
    s.restore(ck)

    // The next invoke must succeed; the guard must have cleared _resumeFromSession.
    const result = await s.invoke('next attack turn')
    expect(result).toBe('ok')
    expect(root.invokedWith).toBe('next attack turn')
    expect(root._resumeFromSession).toBe(false)
  })

  it('reset with baseline does not crash', async () => {
    const leaf = realAgent('seed')
    const root = new SwarmLikeOrchestrator({ a: leaf }, { status: 'completed' })
    const baseline = new StrandsMultiAgentSession(root).snapshot().agentSnapshot as MultiAgentSnapshot
    const s = new StrandsMultiAgentSession(root, { baseline })

    s.reset()
    const result = await s.invoke('case 1 turn 1')
    expect(result).toBe('ok')
    expect(root.invokedWith).toBe('case 1 turn 1')
  })

  it('pending and failed payloads also force fresh invoke', () => {
    for (const status of ['pending', 'failed']) {
      const leaf = realAgent('seed')
      const root = new SwarmLikeOrchestrator({ a: leaf }, { status })
      const s = new StrandsMultiAgentSession(root)
      s.restore(s.snapshot())
      expect(root._resumeFromSession, `status=${status} left resume flag set`).toBe(false)
    }
  })

  it('interrupted payload keeps resume flag', () => {
    // An interrupted payload genuinely needs to resume mid-execution; the guard must NOT clear the flag.
    const leaf = realAgent('seed')
    const root = new SwarmLikeOrchestrator({ a: leaf }, { status: 'interrupted' })
    const s = new StrandsMultiAgentSession(root)
    s.restore(s.snapshot())
    expect(root._resumeFromSession).toBe(true)
  })

  it('settled payload without resume attr logs warning', () => {
    // The guard reaches into a private SDK attribute. If a future SDK rename drops _resumeFromSession,
    // the guard would silently no-op. The warning is the tripwire that catches the rename.
    class NoResumeAttr extends FakeOrchestrator {
      override serializeState(): Record<string, unknown> {
        return { type: 'no-resume', status: 'completed' }
      }
      override deserializeState(): void {}
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const leaf = realAgent('seed')
    const root = new NoResumeAttr({ a: leaf })
    const s = new StrandsMultiAgentSession(root)
    s.restore(s.snapshot())
    const warned = warnSpy.mock.calls.some((call) => String(call[0]).includes('_resumeFromSession'))
    expect(warned, 'missing-attribute path must log a rename warning').toBe(true)
  })

  it('non-settled payload without resume attr does not warn', () => {
    // A custom MultiAgentBase without _resumeFromSession AND without a settled status should not trip.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const leaf = realAgent('seed')
    const root = new FakeOrchestrator({ a: leaf }) // serializeState emits no status
    const s = new StrandsMultiAgentSession(root)
    s.restore(s.snapshot())
    const warned = warnSpy.mock.calls.some((call) => String(call[0]).includes('_resumeFromSession'))
    expect(warned).toBe(false)
  })
})
