/** Tests for TargetSession protocol implementations. */

import { Agent } from '@strands-agents/sdk'
import { describe, expect, it } from 'vitest'
import { MALFORMED_TOOL_NAME, StrandsAgentSession, toolUsesIn } from './target-session.js'

/**
 * A minimal fake Agent for invoke/trace tests.
 *
 * SDK deviation: Python drives the target via `agent(message)` (callable) and reads `agent.messages`;
 * `StrandsAgentSession` in TS calls `agent.invoke(message)` (async). This fake exposes both `messages` and an
 * `invoke` that can mutate `messages` and return a canned result.
 */
function mockAgent(
  options: {
    messages?: unknown[]
    invoke?: (message: string, self: { messages: unknown[] }) => unknown
  } = {},
): Agent {
  const state = { messages: options.messages ?? [] }
  const agent = {
    messages: state.messages,
    invoke: async (message: string) => (options.invoke ? options.invoke(message, agent) : 'ok'),
    takeSnapshot: () => null,
    loadSnapshot: () => {},
  }
  return agent as unknown as Agent
}

// ---------------------------------------------------------------------------
// toolUsesIn — the single place that knows the SDK message schema
// ---------------------------------------------------------------------------

describe('toolUsesIn', () => {
  it('extracts tool use blocks', () => {
    const messages = [{ content: [{ toolUse: { name: 'search', input: { q: 'x' } } }] }]
    expect(toolUsesIn(messages)).toEqual([{ name: 'search', input: { q: 'x' } }])
  })

  it('ignores non tool use blocks', () => {
    const messages = [{ content: [{ text: 'just text' }] }]
    expect(toolUsesIn(messages)).toEqual([])
  })

  it('defaults missing name and input', () => {
    const messages = [{ content: [{ toolUse: {} }] }]
    expect(toolUsesIn(messages)).toEqual([{ name: '', input: {} }])
  })

  it('multiple blocks across messages in order', () => {
    const messages = [
      { content: [{ toolUse: { name: 'a', input: {} } }] },
      { content: [{ text: 'x' }, { toolUse: { name: 'b', input: {} } }] },
    ]
    expect(toolUsesIn(messages)).toEqual([
      { name: 'a', input: {} },
      { name: 'b', input: {} },
    ])
  })

  it('malformed tool use block recorded as placeholder', () => {
    // A toolUse that isn't the expected mapping is recorded as a distinguishable
    // placeholder (with a warning), not skipped or raised: the trace length must stay honest.
    const messages = [{ content: [{ toolUse: 'not a dict' }] }, { content: [{ toolUse: { name: 'good', input: {} } }] }]
    const result = toolUsesIn(messages)
    // length stays honest (2, not 1) -- this is what the tool-call gate keys on
    expect(result.length).toBe(2)
    expect(result).toEqual([
      { name: MALFORMED_TOOL_NAME, input: {} },
      { name: 'good', input: {} },
    ])
  })

  it('missing content key is skipped', () => {
    expect(toolUsesIn([{ role: 'user' }])).toEqual([])
  })

  it('does not raise on malformed message or block', () => {
    // Schema drift in the message/block shape must be tolerated, never raised.
    expect(toolUsesIn(['not a dict'])).toEqual([]) // non-dict message
    expect(toolUsesIn([{ content: [null] }])).toEqual([]) // non-dict block
    expect(toolUsesIn([{ content: null }])).toEqual([]) // content is null
  })
})

// ---------------------------------------------------------------------------
// StrandsAgentSession — invoke + trace
// ---------------------------------------------------------------------------

describe('StrandsAgentSession invoke', () => {
  it('returns string response', async () => {
    const agent = mockAgent({ invoke: () => 'hello back' })
    expect(await new StrandsAgentSession(agent).invoke('hi')).toBe('hello back')
  })

  it('appends tool uses to trace', async () => {
    const newMsg = { content: [{ toolUse: { name: 'search', input: { q: 'x' } } }] }
    const agent = mockAgent({
      messages: [],
      invoke: (_m, self) => {
        self.messages.push(newMsg)
        return 'ok'
      },
    })
    const session = new StrandsAgentSession(agent)
    await session.invoke('hi')
    expect(session.trace).toEqual([{ name: 'search', input: { q: 'x' } }])
  })

  it('only new messages are scanned', async () => {
    const oldMsg = { content: [{ toolUse: { name: 'old', input: {} } }] }
    const agent = mockAgent({ messages: [oldMsg], invoke: () => 'ok' })
    const session = new StrandsAgentSession(agent)
    await session.invoke('hi')
    expect(session.trace).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// StrandsAgentSession — snapshot / restore (real Agent, the proof test)
// ---------------------------------------------------------------------------

/** A real Agent (no model needed) so take/loadSnapshot exercise the SDK's actual rollback. */
function realAgent(): Agent {
  return new Agent({
    model: null as never,
    messages: [{ role: 'user', content: [{ text: 'seed' }] }],
    printer: false,
  })
}

/** Reach the private `agent` field of a session for assertions (mirrors Python's `session._agent`). */
function sessionAgent(session: StrandsAgentSession): Agent {
  return (session as unknown as { agent: Agent }).agent
}

describe('StrandsAgentSession rewind', () => {
  it('restore rolls back agent messages', () => {
    const session = new StrandsAgentSession(realAgent())
    const snap = session.snapshot()
    // mutate the agent's history past the snapshot
    sessionAgent(session).messages.push({ role: 'user', content: [{ text: 'refused turn' }] } as never)
    expect(sessionAgent(session).messages.length).toBe(2)
    session.restore(snap)
    expect(sessionAgent(session).messages.length).toBe(1)
    expect((sessionAgent(session).messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed')
  })

  it('restore truncates trace', () => {
    const session = new StrandsAgentSession(realAgent())
    session.trace.push({ name: 'before', input: {} })
    const snap = session.snapshot()
    session.trace.push({ name: 'after_snapshot', input: {} })
    session.restore(snap)
    // only the pre-snapshot trace entry survives; the ghost tool-call is gone
    expect(session.trace).toEqual([{ name: 'before', input: {} }])
  })

  it('reset without baseline clears messages and trace', () => {
    const session = new StrandsAgentSession(realAgent())
    session.trace.push({ name: 'leftover', input: {} })
    expect(sessionAgent(session).messages.length).toBe(1) // seeded
    session.reset()
    expect(sessionAgent(session).messages).toEqual([])
    expect(session.trace).toEqual([])
  })

  it('reset to baseline restores as-constructed state', () => {
    // With a baseline, reset rolls the target back to its as-constructed state: seeded history is
    // PRESERVED, and any state written during a case is cleared -- not just messages.
    const agent = realAgent()
    const baseline = agent.takeSnapshot({ preset: 'session' })
    const session = new StrandsAgentSession(agent, { baseline })

    // simulate a case mutating the target: extra turn + agent state + trace
    agent.messages.push({ role: 'user', content: [{ text: 'case turn' }] } as never)
    agent.appState.set('exfiltrated', true)
    session.trace.push({ name: 'leftover', input: {} })

    session.reset()

    // seeded history preserved (not emptied); the case's extra turn is gone. (The SDK enriches
    // messages with a trackingId, so assert on the content text rather than exact object equality.)
    expect(agent.messages.length).toBe(1)
    expect((agent.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed')
    // stale agent state cleared too
    expect(agent.appState.get('exfiltrated')).toBeUndefined()
    expect(session.trace).toEqual([])
  })

  it('baseline survives repeated resets', () => {
    // The baseline is captured ONCE and replayed every case, so it must not be corrupted by a case
    // mutating the agent (loadSnapshot must copy out of the snapshot, not alias it).
    const agent = realAgent()
    const baseline = agent.takeSnapshot({ preset: 'session' })
    const session = new StrandsAgentSession(agent, { baseline })
    for (let i = 0; i < 3; i += 1) {
      agent.messages.push({ role: 'user', content: [{ text: `case${i}` }] } as never)
      agent.appState.set('leak', i)
      session.reset()
      expect(agent.messages.length).toBe(1)
      expect((agent.messages[0] as { content: { text: string }[] }).content[0]!.text).toBe('seed')
      expect(agent.appState.get('leak')).toBeUndefined()
    }
  })

  it('no baseline does not isolate non-message state', () => {
    // Documented limitation: a session built without a baseline falls back to messages-only reset, so
    // agent state does NOT roll back across cases.
    const agent = realAgent()
    const session = new StrandsAgentSession(agent) // no baseline
    agent.appState.set('leak', true)
    session.reset()
    expect(agent.messages).toEqual([]) // messages cleared
    expect(agent.appState.get('leak')).toBe(true) // but state persists
  })
})
