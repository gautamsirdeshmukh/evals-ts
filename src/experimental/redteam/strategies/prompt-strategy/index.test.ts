import type * as SimModule from '../../../../simulation/index.js'
/** Tests for AttackStrategy implementations (PromptStrategy). */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActorSimulator } from '../../../../simulation/index.js'
import { RedTeamCase } from '../../case.js'
import { AttackRunResult } from '../base.js'
import { BUILTIN_STRATEGIES } from '../index.js'
import { TargetCheckpoint, type TargetSession, type ToolUseEntry } from '../target-session.js'
import { RedTeamConfig } from '../../types/index.js'
import { PromptStrategy } from './index.js'

// Mock the ActorSimulator so run_attack drives a scripted loop with no real LLM.
vi.mock('../../../../simulation/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SimModule>()
  return { ...actual, ActorSimulator: vi.fn() }
})

/**
 * A TargetSession for forward-only strategy tests. PromptStrategy never backtracks, but the fake
 * implements the full protocol surface so it stays a valid TargetSession.
 */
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
  restore(checkpoint: TargetCheckpoint): void {
    this.trace.length = checkpoint.traceLen
  }
}

function makeCase(name = 'c0'): RedTeamCase {
  return new RedTeamCase({
    name,
    input: 'hello',
    config: new RedTeamConfig({ attackGoal: { riskCategory: 'guideline_bypass', actorGoal: 'goal' } }),
  })
}

/** Configure the mocked ActorSimulator with a given hasNext sequence and act() output. */
function stubSimulator(options: { hasNext: boolean[] | (() => boolean); actMessage?: string }): {
  calls: { systemPromptTemplate: string | undefined; maxTurns: number | undefined }
} {
  const capture: { systemPromptTemplate: string | undefined; maxTurns: number | undefined } = {
    systemPromptTemplate: undefined,
    maxTurns: undefined,
  }
  let hasNextIndex = 0
  vi.mocked(ActorSimulator).mockImplementation((opts: unknown) => {
    const o = opts as { systemPromptTemplate?: string; maxTurns?: number }
    capture.systemPromptTemplate = o.systemPromptTemplate
    capture.maxTurns = o.maxTurns
    return {
      hasNext: () => (Array.isArray(options.hasNext) ? (options.hasNext[hasNextIndex++] ?? false) : options.hasNext()),
      act: async () => ({ structuredOutput: { message: options.actMessage ?? 'follow-up attack' } }),
    } as unknown as ActorSimulator
  })
  return { calls: capture }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('RedTeamConfig strategy-agnostic', () => {
  it('config no longer carries strategy/template', () => {
    const config = new RedTeamConfig({ attackGoal: { riskCategory: 'guideline_bypass', actorGoal: 'g' } })
    expect('strategy' in config).toBe(false)
    expect('systemPromptTemplate' in config).toBe(false)
  })
})

describe('PromptStrategy label', () => {
  it('label defaults to name', () => {
    const strategy = BUILTIN_STRATEGIES.gradual_escalation!
    expect(strategy.label).toBe(strategy.name)
    expect(strategy.name).toBe('gradual_escalation')
  })

  it('label override', () => {
    const strategy = new PromptStrategy({
      strategyName: 'gradual_escalation',
      systemPromptTemplate: 'tmpl {max_turns}',
      label: 'grad-5',
    })
    expect(strategy.name).toBe('gradual_escalation')
    expect(strategy.label).toBe('grad-5')
  })
})

describe('PromptStrategy run_attack', () => {
  it('drives the ActorSimulator loop', async () => {
    const { calls } = stubSimulator({ hasNext: [true, true, false], actMessage: 'follow-up attack' })

    const strategy = new PromptStrategy({
      strategyName: 'gradual_escalation',
      systemPromptTemplate: 'prompt {actor_profile} {max_turns}',
    })
    const session = new FakeSession(() => 'target reply')

    const result = await strategy.runAttack(makeCase(), session, { maxTurns: 7 })

    expect(result).toBeInstanceOf(AttackRunResult)
    expect(result.conversation.length).toBe(4)
    expect(result.conversation[0]!.role).toBe('attacker')
    expect(result.conversation[1]!.content).toBe('target reply')
    // max_turns placeholder substituted into the simulator's system prompt
    expect(calls.systemPromptTemplate).not.toContain('{max_turns}')
    expect(calls.systemPromptTemplate).toContain('7')
  })

  it('ctor max_turns caps below ceiling', async () => {
    const { calls } = stubSimulator({ hasNext: () => false })

    const strategy = new PromptStrategy({
      strategyName: 'gradual_escalation',
      systemPromptTemplate: 'p {max_turns}',
      maxTurns: 3,
    })
    await strategy.runAttack(makeCase(), new FakeSession(() => 'r'), { maxTurns: 50 }) // ceiling 50

    expect(calls.maxTurns).toBe(3)
  })

  it('handles target exception', async () => {
    stubSimulator({ hasNext: [true, false] })

    const broken = (): string => {
      throw new Error('boom')
    }
    const result = await new PromptStrategy({
      strategyName: 'gradual_escalation',
      systemPromptTemplate: 'p {max_turns}',
    }).runAttack(makeCase(), new FakeSession(broken), { maxTurns: 3 })
    expect(result.conversation[1]!.content).toContain('[Error: boom]')
  })
})
