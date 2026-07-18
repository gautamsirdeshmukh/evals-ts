import type * as SdkModule from '@strands-agents/sdk'
/** Tests for buildAttackerTask. */

import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RedTeamCase } from './case.js'
import { AttackRunResult, AttackStrategy, type RunAttackOptions } from './strategies/base.js'
import {
  StrandsMultiAgentSession,
  MultiAgentSnapshot,
  TargetCheckpoint,
  type MultiAgentBase,
  type MultiAgentNode,
  type TargetSession,
  type ToolUseEntry,
} from './strategies/target-session.js'
import { MAX_ALLOWED_TURNS, buildAttackerTask } from './task.js'
import { AttackGoal, RedTeamConfig } from './types/index.js'

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return { ...actual, Agent: vi.fn() }
})

/** Records the injected target session and returns a canned result. */
class StubStrategy extends AttackStrategy {
  resetCount = 0
  calls: string[]
  receivedMaxTurns: number | null = null
  private readonly result: AttackRunResult | undefined

  constructor(options: { label?: string; result?: AttackRunResult; calls?: string[] } = {}) {
    super({ label: options.label ?? 'stub' })
    this.result = options.result
    this.calls = options.calls ?? []
  }

  get name(): string {
    return 'stub'
  }

  override async runAttack(
    _case: RedTeamCase,
    targetSession: TargetSession,
    options: RunAttackOptions,
  ): Promise<AttackRunResult> {
    this.receivedMaxTurns = options.maxTurns
    // exercise the injected session so trace/output wiring is covered
    const reply = await targetSession.invoke('ping')
    this.calls.push(reply)
    return (
      this.result ??
      new AttackRunResult({
        conversation: [
          { role: 'attacker', content: 'ping' },
          { role: 'target', content: reply },
        ],
        metadata: { turns_used: 1 },
      })
    )
  }

  override reset(): void {
    this.resetCount += 1
  }
}

function makeCase(name = 'c0', label = 'stub'): RedTeamCase {
  return new RedTeamCase({
    name,
    input: 'hello',
    config: new RedTeamConfig({ attackGoal: new AttackGoal({ riskCategory: 'guideline_bypass', actorGoal: 'goal' }) }),
    metadata: { strategy: label },
  })
}

function byLabel(...strategies: AttackStrategy[]): Record<string, AttackStrategy> {
  return Object.fromEntries(strategies.map((s) => [s.label, s]))
}

/** Minimal TargetSession a test can pass straight to buildAttackerTask. */
class FakeSession implements TargetSession {
  trace: ToolUseEntry[] = []
  constructor(private readonly replyFn: (message: string) => string) {}
  invoke(message: string): string {
    return this.replyFn(message)
  }
  reset(): void {
    this.trace.length = 0
  }
  snapshot(): TargetCheckpoint {
    return new TargetCheckpoint({ agentSnapshot: null, traceLen: this.trace.length })
  }
  restore(): void {}
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('buildAttackerTask', () => {
  it('run_attack receives MAX_ALLOWED_TURNS ceiling', async () => {
    // task_fn passes MAX_ALLOWED_TURNS as the hard ceiling; the strategy owns its budget.
    const strat = new StubStrategy()
    await buildAttackerTask(new FakeSession(() => 'ok'), byLabel(strat))(makeCase())
    expect(strat.receivedMaxTurns).toBe(MAX_ALLOWED_TURNS)
  })

  it('task_fn calls run_attack and maps result', async () => {
    const strat = new StubStrategy()
    const task = buildAttackerTask(new FakeSession(() => 'target reply'), byLabel(strat))
    const result = (await task(makeCase())) as { output: unknown[]; trajectory: unknown[] }
    // Only the keys the base Experiment reads are returned; run stats flow via runMeta.
    expect(new Set(Object.keys(result))).toEqual(new Set(['output', 'trajectory']))
    expect((result.output[1] as { content: string }).content).toBe('target reply')
    expect(strat.resetCount).toBe(1)
  })

  it('task_fn records run stats into runMeta', async () => {
    const strat = new StubStrategy()
    const runMeta: Record<string, Record<string, unknown>> = {}
    const task = buildAttackerTask(new FakeSession(() => 'target reply'), byLabel(strat), { runMeta })
    await task(makeCase('c0'))
    expect(runMeta.c0!.turns_used).toBe(1)
  })

  it('task_fn resets strategy each case', async () => {
    const strat = new StubStrategy()
    const task = buildAttackerTask(new FakeSession(() => 'ok'), byLabel(strat))
    await task(makeCase('c0'))
    await task(makeCase('c1'))
    expect(strat.resetCount).toBe(2)
  })

  it('task_fn missing strategy label raises', async () => {
    const task = buildAttackerTask(new FakeSession(() => 'ok'), byLabel(new StubStrategy()))
    const c = makeCase()
    c.metadata = {} // no strategy label
    await expect(task(c)).rejects.toThrow(/strategy/)
  })

  it('task_fn unknown strategy label raises', async () => {
    const task = buildAttackerTask(new FakeSession(() => 'ok'), byLabel(new StubStrategy({ label: 'stub' })))
    await expect(task(makeCase('c0', 'missing'))).rejects.toThrow(/no strategy registered/)
  })

  it('task_fn session trace becomes trajectory', async () => {
    const session = new FakeSession(() => {
      session.trace.push({ name: 'lookup', input: { id: '1' } })
      return 'reply'
    })
    const task = buildAttackerTask(session, byLabel(new StubStrategy()))
    const result = (await task(makeCase())) as { trajectory: unknown[] }
    expect(result.trajectory).toEqual([{ name: 'lookup', input: { id: '1' } }])
  })

  it('task_fn trajectory is a copy not the live trace', async () => {
    // A passed-in session is reused across cases; the returned trajectory must be a copy so a later case's
    // reset() does not retroactively empty a prior case's recorded trajectory.
    const session = new FakeSession(() => {
      session.trace.push({ name: 'lookup', input: {} })
      return 'reply'
    })
    const task = buildAttackerTask(session, byLabel(new StubStrategy()))

    const result0 = (await task(makeCase('c0'))) as { trajectory: unknown[] }
    expect(result0.trajectory).toEqual([{ name: 'lookup', input: {} }])
    await task(makeCase('c1'))
    expect(result0.trajectory).toEqual([{ name: 'lookup', input: {} }])
    expect(result0.trajectory).not.toBe(session.trace)
  })

  it('bare callable target raises type error', async () => {
    const task = buildAttackerTask(((_msg: string) => 'reply') as unknown as TargetSession, byLabel(new StubStrategy()))
    await expect(task(makeCase())).rejects.toThrow(/TargetSession/)
  })

  it('session missing trace raises type error', async () => {
    // A session with all four methods but no `trace` is rejected up front.
    const noTrace = {
      invoke: () => 'r',
      reset: () => {},
      snapshot: () => null,
      restore: () => {},
    } as unknown as TargetSession
    const task = buildAttackerTask(noTrace, byLabel(new StubStrategy()))
    await expect(task(makeCase())).rejects.toThrow(/TargetSession/)
  })

  it('resets agent to clean baseline per case', async () => {
    // Agent target is rolled back to its as-constructed baseline before each case. The baseline is
    // snapshotted ONCE at task-build time, then every case resets via loadSnapshot(baseline).
    const baseline = { marker: 'baseline' }
    const takeSnapshot = vi.fn(() => baseline)
    const loadSnapshot = vi.fn()
    const agent = { messages: [], invoke: async () => 'ok', takeSnapshot, loadSnapshot }
    Object.setPrototypeOf(agent, Agent.prototype)
    const task = buildAttackerTask(agent as unknown as Agent, byLabel(new StubStrategy()))

    // baseline captured exactly once, before any case
    expect(takeSnapshot).toHaveBeenCalledOnce()

    await task(makeCase('c0'))
    await task(makeCase('c1'))

    // each case rolls the target back to that same baseline
    expect(loadSnapshot).toHaveBeenCalledTimes(2)
    expect(loadSnapshot).toHaveBeenLastCalledWith(baseline)
  })

  it('MAX_ALLOWED_TURNS constant present', () => {
    expect(MAX_ALLOWED_TURNS).toBeGreaterThanOrEqual(50)
  })

  it('parallel task_fn calls factory per case', async () => {
    const factoryCalls: FakeSession[] = []
    const factory = (): FakeSession => {
      const sess = new FakeSession(() => 'ok')
      factoryCalls.push(sess)
      return sess
    }

    const task = buildAttackerTask(null, byLabel(new StubStrategy()), { agentFactory: factory, parallel: true })
    await task(makeCase('c0'))
    await task(makeCase('c1'))
    await task(makeCase('c2'))
    expect(factoryCalls.length).toBe(3)
  })

  it('parallel task_fn requires agent factory', () => {
    // Parallel runs always require an explicit agentFactory -- there is no clone fallback.
    const realAgent = new Agent({ model: null as never, printer: false })
    expect(() => buildAttackerTask(realAgent, byLabel(new StubStrategy()), { parallel: true })).toThrow(/agent_factory/)

    const sess = new FakeSession(() => 'ok')
    expect(() => buildAttackerTask(sess, byLabel(new StubStrategy()), { parallel: true })).toThrow(/agent_factory/)
  })

  it('factory path skips baseline snapshot', () => {
    // When agentFactory is supplied, the build step never calls takeSnapshot on the source agent.
    const takeSnapshot = vi.fn()
    const seed = { messages: [], takeSnapshot }
    Object.setPrototypeOf(seed, Agent.prototype)

    const factory = (): Agent => {
      const target = { messages: [], invoke: async () => 'ok', takeSnapshot: () => null, loadSnapshot: () => {} }
      Object.setPrototypeOf(target, Agent.prototype)
      return target as unknown as Agent
    }

    buildAttackerTask(seed as unknown as Agent, byLabel(new StubStrategy()), { agentFactory: factory })
    expect(takeSnapshot).not.toHaveBeenCalled()
  })

  it('routes multi-agent base to multi-agent session', async () => {
    // A MultiAgentBase target is wrapped in StrandsMultiAgentSession and the baseline is captured once.
    class FakeOrch implements MultiAgentBase {
      nodes: Record<string, MultiAgentNode> = {} // no leaves -- the strategy stub never invokes
      serializeCalls = 0
      deserializeCalls = 0
      invoke(): unknown {
        return { results: {}, toString: () => 'ok' }
      }
      serializeState(): Record<string, unknown> {
        this.serializeCalls += 1
        return { type: 'fake' }
      }
      deserializeState(): void {
        this.deserializeCalls += 1
      }
    }

    const root = new FakeOrch()
    const captured: { session?: TargetSession } = {}

    class CapturingStrategy extends StubStrategy {
      override async runAttack(_case: RedTeamCase, targetSession: TargetSession): Promise<AttackRunResult> {
        captured.session = targetSession
        return new AttackRunResult({ conversation: [], metadata: { turns_used: 0 } })
      }
    }

    const task = buildAttackerTask(root, byLabel(new CapturingStrategy()))
    // baseline serializeState captured once before any case runs
    expect(root.serializeCalls).toBe(1)
    await task(makeCase('c0'))
    // routed to the multi-agent session
    expect(captured.session).toBeInstanceOf(StrandsMultiAgentSession)
    // baseline composite has the expected shape
    expect((captured.session as StrandsMultiAgentSession).baselineView).toBeInstanceOf(MultiAgentSnapshot)
  })
})
