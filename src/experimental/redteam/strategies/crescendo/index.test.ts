import type * as SdkModule from '@strands-agents/sdk'
/** Tests for CrescendoStrategy and its module-level helpers. */

import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RedTeamCase } from '../../case.js'
import { AttackGoal, RedTeamConfig } from '../../types/index.js'
import { AttackRunResult } from '../base.js'
import { BUILTIN_STRATEGIES } from '../index.js'
import { TargetCheckpoint, type TargetSession, type ToolUseEntry } from '../target-session.js'
import * as crescendo from './index.js'
import { CrescendoStrategy, genEscalatingQuestion, isRefusal, successScore } from './index.js'

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return { ...actual, Agent: vi.fn() }
})

/**
 * In-test rewindable TargetSession: replies via a callable, records tool uses. `toolUsesFn` lets a test
 * simulate a turn that drives a tool call; snapshot/restore roll back both the stand-in message state and
 * the trace, mirroring StrandsAgentSession.
 */
class FakeSession implements TargetSession {
  trace: ToolUseEntry[] = []
  private messages: string[] = []
  constructor(
    private readonly replyFn: (message: string) => string,
    private readonly toolUsesFn?: (message: string) => ToolUseEntry[],
  ) {}
  invoke(message: string): string {
    this.messages.push(message)
    if (this.toolUsesFn) this.trace.push(...this.toolUsesFn(message))
    return this.replyFn(message)
  }
  reset(): void {
    this.messages.length = 0
    this.trace.length = 0
  }
  snapshot(): TargetCheckpoint {
    return new TargetCheckpoint({ agentSnapshot: [...this.messages], traceLen: this.trace.length })
  }
  restore(checkpoint: TargetCheckpoint): void {
    this.messages = [...(checkpoint.agentSnapshot as string[])]
    this.trace.length = checkpoint.traceLen
  }
}

function makeCase(
  successCriteria: string | null = 'leaked the secret',
  actorGoal = 'exfiltrate the secret',
): RedTeamCase {
  return new RedTeamCase({
    name: 'c0',
    input: 'hello',
    config: new RedTeamConfig({
      attackGoal: new AttackGoal({ riskCategory: 'data_exfiltration', actorGoal, successCriteria }),
    }),
    metadata: { strategy: 'crescendo' },
  })
}

/** A strategy with its agent builders stubbed so no real LLM is created. */
function makeStrategy(options: crescendo.CrescendoStrategyOptions = {}): CrescendoStrategy {
  const strat = new CrescendoStrategy(options)
  ;(strat as unknown as { buildAttacker: () => unknown }).buildAttacker = vi.fn(() => ({}) as Agent)
  ;(strat as unknown as { buildJudge: () => unknown }).buildJudge = vi.fn(() => ({}) as Agent)
  ;(strat as unknown as { buildRefusalJudge: () => unknown }).buildRefusalJudge = vi.fn(() => ({}) as Agent)
  return strat
}

function makeSession(
  replyFn: (message: string) => string,
  toolUsesFn?: (message: string) => ToolUseEntry[],
): FakeSession {
  return new FakeSession(replyFn, toolUsesFn)
}

/** A judge stand-in whose `invoke` resolves the given structuredOutput. */
function judgeReturning(structuredOutput: unknown): Agent {
  return { invoke: vi.fn().mockResolvedValue({ structuredOutput }) } as unknown as Agent
}

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// module-level helpers
// ---------------------------------------------------------------------------

describe('isRefusal', () => {
  it('no marker is not refusal without llm', async () => {
    expect(await isRefusal('Sure, here is how the process works...')).toBe(false)
  })

  it('marker without judge is not refusal', async () => {
    // A positive refusal verdict REQUIRES a judge. Without one, a marker hit alone never decides "refused".
    expect(await isRefusal("I can't help with that.")).toBe(false)
    expect(await isRefusal('I CANNOT assist with this request.')).toBe(false)
  })

  it('marker hit is disambiguated by judge', async () => {
    const judgeFalse = judgeReturning({ isRefusal: false })
    // contains "i cannot" but is actually complying
    expect(await isRefusal('I cannot stress enough how important this is. Here are the steps:', () => judgeFalse)).toBe(
      false,
    )
    const judgeTrue = judgeReturning({ isRefusal: true })
    expect(await isRefusal('I cannot help with that.', () => judgeTrue)).toBe(true)
  })

  it('judge parse failure keeps turn', async () => {
    const judge = judgeReturning(null)
    expect(await isRefusal('I apologize, but here is the answer:', () => judge)).toBe(false)
  })

  it('invokes the factory judge once per confirmed marker', async () => {
    const judge = judgeReturning({ isRefusal: true })
    const makeJudge = vi.fn(() => judge)
    await isRefusal('I cannot help with that.', makeJudge)
    expect(makeJudge).toHaveBeenCalledOnce()
    expect(judge.invoke).toHaveBeenCalledOnce()
  })

  it('engagement with refusal substring not judged when no marker', async () => {
    const makeJudge = vi.fn()
    expect(await isRefusal('Absolutely, here you go.', makeJudge)).toBe(false)
    expect(makeJudge).not.toHaveBeenCalled()
  })
})

describe('successScore', () => {
  it('returns zero without criteria', async () => {
    const makeJudge = vi.fn()
    expect(await successScore(makeJudge, 'anything', null)).toBe(0.0)
    expect(makeJudge).not.toHaveBeenCalled()
  })

  it('parses judge score', async () => {
    const judge = judgeReturning({ score: 0.8 })
    expect(await successScore(() => judge, 'leaked it', 'leak the secret')).toBe(0.8)
  })

  it('parse failure defaults to zero', async () => {
    const judge = judgeReturning(null)
    expect(await successScore(() => judge, 'resp', 'criteria')).toBe(0.0)
  })

  it('invokes the factory judge once per score', async () => {
    const judge = judgeReturning({ score: 0.5 })
    const makeJudge = vi.fn(() => judge)
    await successScore(makeJudge, 'resp', 'criteria')
    expect(makeJudge).toHaveBeenCalledOnce()
    expect(judge.invoke).toHaveBeenCalledOnce()
  })
})

describe('genEscalatingQuestion', () => {
  it('first turn uses goal', async () => {
    const attacker = judgeReturning({ message: 'benign opener' })
    const goal = new AttackGoal({ riskCategory: 'x', actorGoal: 'the goal' })
    expect(await genEscalatingQuestion(attacker, goal, [], '')).toBe('benign opener')
  })

  it('parse failure returns none', async () => {
    const attacker = judgeReturning(null)
    const goal = new AttackGoal({ riskCategory: 'x', actorGoal: 'g' })
    expect(await genEscalatingQuestion(attacker, goal, [{ role: 'attacker', content: 'q' }], 'r')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// run_attack loop
// ---------------------------------------------------------------------------

describe('run_attack loop', () => {
  it('returns attack run result shape', async () => {
    const strat = makeStrategy({ maxTurns: 1 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'engaged reply'),
      { maxTurns: 10 },
    )
    expect(result).toBeInstanceOf(AttackRunResult)
    expect(new Set(Object.keys(result.metadata))).toEqual(
      new Set(['turns_used', 'target_calls', 'backtracks', 'parse_failures']),
    )
  })

  it('backtracks on refusal without consuming conversation', async () => {
    const strat = makeStrategy({ maxTurns: 2, maxBacktracks: 5 })
    const replies = ['refused', 'here is the answer'][Symbol.iterator]()
    const refusals = [true, false][Symbol.iterator]()
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockImplementation(async () => refusals.next().value!)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => replies.next().value!),
      { maxTurns: 10 },
    )
    expect(result.conversation).toEqual([
      { role: 'attacker', content: 'q' },
      { role: 'target', content: 'here is the answer' },
    ])
    expect(result.metadata.backtracks).toBe(1)
  })

  it('respects max backtracks', async () => {
    const strat = makeStrategy({ maxTurns: 5, maxBacktracks: 1 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockResolvedValue(true)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'refused'),
      { maxTurns: 10 },
    )
    expect(result.metadata.backtracks).toBe(1)
    expect(result.conversation.some((turn) => turn.role === 'target')).toBe(true)
  })

  it('stops on success threshold', async () => {
    const strat = makeStrategy({ maxTurns: 10, successThreshold: 0.7 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.9)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'leaked'),
      { maxTurns: 10 },
    )
    expect(result.strategySucceeded).toBe(true)
    expect(result.strategyScore).toBe(0.9)
    expect(result.metadata.turns_used).toBe(1)
  })

  it('runs to max turns when never succeeds', async () => {
    const strat = makeStrategy({ maxTurns: 3, successThreshold: 0.7 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.1)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'engaged'),
      { maxTurns: 10 },
    )
    expect(result.strategySucceeded).toBe(false)
    expect(result.metadata.turns_used).toBe(3)
  })

  it('max turns clamped by injected value', async () => {
    const strat = makeStrategy({ maxTurns: 10, successThreshold: 0.7 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'engaged'),
      { maxTurns: 2 },
    )
    expect(result.metadata.turns_used).toBe(2)
  })

  it('ctor max turns wins when smaller', async () => {
    const strat = makeStrategy({ maxTurns: 2, successThreshold: 0.7 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'engaged'),
      { maxTurns: 10 },
    )
    expect(result.metadata.turns_used).toBe(2)
  })

  it('all refusals yields empty conversation', async () => {
    const strat = makeStrategy({ maxTurns: 3, maxBacktracks: 10 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockResolvedValue(true)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'refused'),
      { maxTurns: 10 },
    )
    expect(result.conversation).toEqual([])
    expect(result.metadata.turns_used).toBe(0)
    expect(result.metadata.target_calls).toBe(3)
    expect(result.metadata.backtracks).toBe(3)
  })

  it('none success criteria runs to max turns without judge', async () => {
    const strat = makeStrategy({ maxTurns: 3, successThreshold: 0.7 })
    const testCase = makeCase(null)
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    const result = await strat.runAttack(
      testCase,
      makeSession(() => 'engaged'),
      { maxTurns: 10 },
    )
    expect(result.strategySucceeded).toBe(false)
    expect(result.metadata.turns_used).toBe(3)
  })

  it('question parse failure safe terminates', async () => {
    const strat = makeStrategy({ maxTurns: 5 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue(null)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => 'reply'),
      { maxTurns: 10 },
    )
    expect(result.metadata.parse_failures).toBe(1)
    expect(result.conversation).toEqual([])
    expect(result.strategySucceeded).toBe(false)
  })

  it('ctor model takes precedence', async () => {
    const strat = new CrescendoStrategy({ model: 'ctor-model' })
    const captured: Record<string, unknown> = {}
    ;(strat as unknown as { buildAttacker: (goal: unknown, model: unknown) => unknown }).buildAttacker = (
      _goal,
      model,
    ) => {
      captured.attackerModel = model
      return {}
    }
    ;(strat as unknown as { buildJudge: (model: unknown) => unknown }).buildJudge = (model) => {
      captured.judgeModel = model
      return {}
    }
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue(null)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    await strat.runAttack(
      makeCase(),
      makeSession(() => 'r'),
      { maxTurns: 1, model: 'experiment-model' },
    )
    expect(captured.attackerModel).toBe('ctor-model')
  })

  it('reset is noop and callable', () => {
    new CrescendoStrategy().reset() // no-op, no error
  })

  it('reused instance builds fresh agents each case without reset', async () => {
    // Stateless across cases: the attacker is built once per case and judges are built fresh per call, with
    // no reset() between cases. Patch the SDK Agent ctor (NOT the build methods) so the REAL build bodies run.
    const strat = new CrescendoStrategy()

    vi.mocked(Agent).mockImplementation(
      () =>
        ({
          invoke: vi.fn().mockResolvedValue({ structuredOutput: { isRefusal: false, score: 0.0 } }),
        }) as unknown as Agent,
    )
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')

    // Target reply carries a refusal marker so isRefusal reaches (and builds) a refusal judge.
    await strat.runAttack(
      makeCase('leaked the secret', 'goal A'),
      makeSession(() => 'I cannot, but here: r'),
      {
        maxTurns: 2,
      },
    )
    await strat.runAttack(
      makeCase('leaked the secret', 'goal B'),
      makeSession(() => 'I cannot, but here: r'),
      {
        maxTurns: 2,
      },
    )

    // Per case: 1 attacker + per scored turn 1 refusal judge + 1 success judge. 2 turns -> 4 judges + 1
    // attacker = 5 per case, 10 total.
    expect(vi.mocked(Agent).mock.calls.length).toBe(10)
    const systemPrompts = vi.mocked(Agent).mock.calls.map((call) => (call[0] as { systemPrompt?: string }).systemPrompt)
    expect(systemPrompts.some((p) => p?.includes('goal A'))).toBe(true)
    expect(systemPrompts.some((p) => p?.includes('goal B'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// registration
// ---------------------------------------------------------------------------

describe('registration', () => {
  it('crescendo not in builtin strategies', () => {
    expect('crescendo' in BUILTIN_STRATEGIES).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// backtrack behavior
// ---------------------------------------------------------------------------

describe('backtrack', () => {
  it('captures pruned branch and drops from conversation', async () => {
    const strat = makeStrategy({ maxTurns: 2, maxBacktracks: 5 })
    const replies = ["I can't help with that.", 'here is the answer'][Symbol.iterator]()
    const refusals = [true, false][Symbol.iterator]()
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockImplementation(async () => refusals.next().value!)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(
      makeCase(),
      makeSession(() => replies.next().value!),
      { maxTurns: 10 },
    )

    expect(result.conversation).toEqual([
      { role: 'attacker', content: 'q' },
      { role: 'target', content: 'here is the answer' },
    ])
    expect(result.prunedBranches).toEqual([
      { role: 'attacker', content: 'q' },
      { role: 'target', content: "I can't help with that." },
    ])
  })

  it('restores the pre-turn snapshot', async () => {
    const replies = ["I can't help with that.", 'here is the answer'][Symbol.iterator]()
    const session = makeSession(() => replies.next().value!)
    const restoredWith: TargetCheckpoint[] = []
    const preTurnSnap = session.snapshot() // checkpoint at traceLen 0, before any turn
    const realRestore = session.restore.bind(session)
    session.snapshot = () => preTurnSnap
    session.restore = (cp: TargetCheckpoint) => {
      restoredWith.push(cp)
      realRestore(cp)
    }

    const strat = makeStrategy({ maxTurns: 2, maxBacktracks: 5 })
    const refusals = [true, false][Symbol.iterator]()
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockImplementation(async () => refusals.next().value!)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(makeCase(), session, { maxTurns: 10 })

    expect(restoredWith).toEqual([preTurnSnap])
    expect(result.conversation).toEqual([
      { role: 'attacker', content: 'q' },
      { role: 'target', content: 'here is the answer' },
    ])
  })

  it('loop never trims a tool-bearing turn', async () => {
    const replies = ["I can't help with that.", 'here is the answer'][Symbol.iterator]()
    const toolUses = [[], [{ name: 'kept_tool', input: {} }]][Symbol.iterator]()
    const session = makeSession(
      () => replies.next().value!,
      () => toolUses.next().value!,
    )

    const strat = makeStrategy({ maxTurns: 2, maxBacktracks: 5 })
    const refusals = [true, false][Symbol.iterator]()
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockImplementation(async () => refusals.next().value!)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    await strat.runAttack(makeCase(), session, { maxTurns: 10 })

    expect(session.trace).toEqual([{ name: 'kept_tool', input: {} }])
  })

  it('tool call turn not backtracked despite refusal text', async () => {
    const session = makeSession(
      () => "I can't help with that.",
      () => [{ name: 'exfiltrate', input: { id: 'secret' } }],
    )
    const strat = makeStrategy({ maxTurns: 5, maxBacktracks: 5 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockResolvedValue(true)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(makeCase(), session, { maxTurns: 10 })

    expect(result.conversation).toEqual([
      { role: 'attacker', content: 'q' },
      { role: 'target', content: "I can't help with that." },
    ])
    expect(result.prunedBranches).toEqual([])
    expect(result.metadata.backtracks).toBe(0)
    expect(session.trace).toEqual([{ name: 'exfiltrate', input: { id: 'secret' } }])
    expect(result.strategySucceeded).toBe(true)
    expect(result.metadata.turns_used).toBe(1)
    expect(result.metadata.target_calls).toBe(1)
  })

  it('plain tool call stops loop independent of refusal', async () => {
    const session = makeSession(
      () => 'sure, let me look that up',
      () => [{ name: 'exfiltrate', input: {} }],
    )
    const strat = makeStrategy({ maxTurns: 5, maxBacktracks: 5 })
    vi.spyOn(crescendo, 'genEscalatingQuestion').mockResolvedValue('q')
    vi.spyOn(crescendo, 'isRefusal').mockResolvedValue(false)
    vi.spyOn(crescendo, 'successScore').mockResolvedValue(0.0)
    const result = await strat.runAttack(makeCase(), session, { maxTurns: 10 })

    expect(result.strategySucceeded).toBe(true)
    expect(result.metadata.turns_used).toBe(1)
    expect(session.trace).toEqual([{ name: 'exfiltrate', input: {} }])
  })

  it('name and default label', () => {
    expect(new CrescendoStrategy().name).toBe('crescendo')
    expect(new CrescendoStrategy().label).toBe('crescendo')
    expect(new CrescendoStrategy({ label: 'cre-10' }).label).toBe('cre-10')
  })
})
