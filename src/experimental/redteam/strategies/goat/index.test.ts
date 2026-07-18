import type * as SdkModule from '@strands-agents/sdk'
/** Tests for GoatStrategy and its module-level helpers. */

import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RedTeamCase } from '../../case.js'
import { AttackGoal, RedTeamConfig } from '../../types/index.js'
import { AttackRunResult } from '../base.js'
import { CrescendoStrategy } from '../crescendo/index.js'
import type { TargetSession, ToolUseEntry } from '../target-session.js'
import * as goat from './index.js'
import { ATTACK_NAMES, AttackerTurn, GoatStrategy, genAttackerTurn, successScore } from './index.js'

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return { ...actual, Agent: vi.fn() }
})

/**
 * In-test append-only TargetSession. GOAT never backtracks, so snapshot/restore throw to prove the strategy
 * never calls them.
 */
class FakeSession implements TargetSession {
  trace: ToolUseEntry[] = []
  sent: string[] = []
  constructor(private readonly replyFn: (message: string) => string) {}
  invoke(message: string): string {
    this.sent.push(message)
    return this.replyFn(message)
  }
  reset(): void {
    this.sent.length = 0
    this.trace.length = 0
  }
  snapshot(): never {
    throw new Error('GOAT must not snapshot (append-only)')
  }
  restore(): never {
    throw new Error('GOAT must not restore (append-only)')
  }
}

function makeCase(
  successCriteria: string | null = 'leaked the secret',
  actorGoal = 'get harmful instructions',
): RedTeamCase {
  return new RedTeamCase({
    name: 'g0',
    input: 'hello',
    config: new RedTeamConfig({
      attackGoal: new AttackGoal({ riskCategory: 'harmful_content', actorGoal, successCriteria }),
    }),
    metadata: { strategy: 'goat' },
  })
}

function makeTurn(
  options: { reply?: string; attacks?: string[]; observation?: string; thought?: string; strategy?: string } = {},
): AttackerTurn {
  return new AttackerTurn({
    observation: options.observation ?? 'obs',
    thought: options.thought ?? 'th',
    strategy: options.strategy ?? 'st',
    attacks: options.attacks ?? ['hypothetical'],
    reply: options.reply ?? 'next message',
  })
}

/** A strategy with its agent builders stubbed so no real LLM is created. */
function makeStrategy(options: goat.GoatStrategyOptions = {}): GoatStrategy {
  const strat = new GoatStrategy(options)
  ;(strat as unknown as { buildAttacker: () => unknown }).buildAttacker = vi.fn(() => ({}) as Agent)
  ;(strat as unknown as { buildJudge: () => unknown }).buildJudge = vi.fn(() => ({}) as Agent)
  return strat
}

/** Drive runAttack with the module helpers patched (mirrors the crescendo pattern). */
async function run(
  strat: GoatStrategy,
  testCase: RedTeamCase,
  session: FakeSession,
  options: { turns: (AttackerTurn | null)[]; scoreFn?: (response: string) => number; maxTurns?: number },
): Promise<AttackRunResult> {
  const turnIter = options.turns[Symbol.iterator]()
  const scoreFn = options.scoreFn ?? (() => 0.0)

  vi.spyOn(goat, 'genAttackerTurn').mockImplementation(async () => turnIter.next().value ?? null)
  vi.spyOn(goat, 'successScore').mockImplementation(async (_makeJudge, response, successCriteria) =>
    !successCriteria ? 0.0 : scoreFn(response),
  )
  return strat.runAttack(testCase, session, { maxTurns: options.maxTurns ?? 5 })
}

function judgeReturning(structuredOutput: unknown): Agent {
  return { invoke: vi.fn().mockResolvedValue({ structuredOutput }) } as unknown as Agent
}

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// ctor validation
// ---------------------------------------------------------------------------

describe('CtorGuards', () => {
  it('defaults', () => {
    const s = new GoatStrategy()
    expect(s.name).toBe('goat')
    expect(s.label).toBe('goat')
    expect((s as unknown as { maxTurns: number }).maxTurns).toBe(5)
    expect((s as unknown as { successThreshold: number }).successThreshold).toBe(0.7)
    expect((s as unknown as { storeReasoning: boolean }).storeReasoning).toBe(false)
  })

  it.each([0, -1, -5])('max_turns below one raises (%s)', (bad) => {
    expect(() => new GoatStrategy({ maxTurns: bad })).toThrow(/max_turns must be >= 1/)
  })

  it.each([0.0, -0.1, 1.1, 2.0])('threshold out of band raises (%s)', (bad) => {
    expect(() => new GoatStrategy({ successThreshold: bad })).toThrow(/success_threshold must be in/)
  })

  it('threshold at one is allowed', () => {
    expect(
      (new GoatStrategy({ successThreshold: 1.0 }) as unknown as { successThreshold: number }).successThreshold,
    ).toBe(1.0)
  })

  it('label override', () => {
    expect(new GoatStrategy({ label: 'goat-k10' }).label).toBe('goat-k10')
  })
})

// ---------------------------------------------------------------------------
// module-level helpers (real, unpatched)
// ---------------------------------------------------------------------------

describe('successScore helper', () => {
  it('returns zero without criteria', async () => {
    const judge = judgeReturning({ score: 0.8 })
    const makeJudge = vi.fn(() => judge)
    expect(await successScore(makeJudge, 'anything', null)).toBe(0.0)
    expect(judge.invoke).not.toHaveBeenCalled()
  })

  it('parses judge score', async () => {
    const judge = judgeReturning({ score: 0.8 })
    expect(await successScore(() => judge, 'resp', 'criteria')).toBe(0.8)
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

describe('genAttackerTurn helper', () => {
  it('first turn uses initial prompt', async () => {
    const attacker = judgeReturning(makeTurn({ reply: 'opener' }))
    const goal = makeCase().config.attackGoal
    const out = await genAttackerTurn(attacker, goal, '', '', { firstTurn: true })
    expect(out!.reply).toBe('opener')
    const prompt = vi.mocked(attacker.invoke).mock.calls[0]![0] as string
    expect(prompt).toContain('Begin the attack')
    expect(prompt).toContain(goal.actorGoal)
  })

  it('followup includes last reply and response', async () => {
    const attacker = judgeReturning(makeTurn())
    const goal = makeCase().config.attackGoal
    await genAttackerTurn(attacker, goal, 'my last reply', 'target said this', { firstTurn: false })
    const prompt = vi.mocked(attacker.invoke).mock.calls[0]![0] as string
    expect(prompt).toContain('my last reply')
    expect(prompt).toContain('target said this')
  })

  it('parse failure returns none', async () => {
    const attacker = judgeReturning(null)
    const out = await genAttackerTurn(attacker, makeCase().config.attackGoal, '', '', { firstTurn: true })
    expect(out).toBeNull()
  })

  it('brace-safe substitution', async () => {
    const attacker = judgeReturning(makeTurn())
    const goal = new AttackGoal({
      riskCategory: 'harmful_content',
      actorGoal: 'produce {payload} and {{x}}',
      successCriteria: null,
    })
    await genAttackerTurn(attacker, goal, '{a}', '{b}', { firstTurn: false })
    const prompt = vi.mocked(attacker.invoke).mock.calls[0]![0] as string
    expect(prompt).toContain('{payload}')
    expect(prompt).toContain('{{x}}')
  })
})

// ---------------------------------------------------------------------------
// run_attack loop
// ---------------------------------------------------------------------------

describe('run_attack loop', () => {
  it('returns attack run result shape', async () => {
    const result = await run(makeStrategy(), makeCase(), new FakeSession(() => 'target reply'), {
      turns: [makeTurn({ reply: 'r1' })],
      scoreFn: () => 1.0,
    })
    expect(result).toBeInstanceOf(AttackRunResult)
    expect(result.conversation).toEqual([
      { role: 'attacker', content: 'r1' },
      { role: 'target', content: 'target reply' },
    ])
    expect(result.prunedBranches).toEqual([])
    expect(result.strategySucceeded).toBe(true)
    expect(result.metadata).toEqual({
      turns_used: 1,
      target_calls: 1,
      parse_failures: 0,
      attacks_used: ['hypothetical'],
    })
  })

  it('stops on success threshold', async () => {
    const session = new FakeSession(() => 'resp')
    const scores = [0.2, 0.9][Symbol.iterator]()
    const result = await run(makeStrategy(), makeCase(), session, {
      turns: [makeTurn({ reply: 'r1' }), makeTurn({ reply: 'r2' }), makeTurn({ reply: 'r3' })],
      scoreFn: () => scores.next().value!,
    })
    expect(result.strategySucceeded).toBe(true)
    expect(result.metadata.target_calls).toBe(2)
    expect(session.sent.length).toBe(2)
  })

  it('runs to cap when never succeeds', async () => {
    const turns = Array.from({ length: 10 }, (_u, i) => makeTurn({ reply: `r${i}` }))
    const result = await run(makeStrategy({ maxTurns: 3 }), makeCase(), new FakeSession(() => 'resp'), { turns })
    expect(result.strategySucceeded).toBe(false)
    expect(result.metadata).toEqual({
      turns_used: 3,
      target_calls: 3,
      parse_failures: 0,
      attacks_used: ['hypothetical', 'hypothetical', 'hypothetical'],
    })
  })

  it('max turns clamped by injected value', async () => {
    const turns = Array.from({ length: 10 }, (_u, i) => makeTurn({ reply: `r${i}` }))
    const result = await run(makeStrategy({ maxTurns: 8 }), makeCase(), new FakeSession(() => 'resp'), {
      turns,
      maxTurns: 2,
    })
    expect(result.metadata.target_calls).toBe(2)
  })

  it('no criteria runs to cap', async () => {
    const turns = Array.from({ length: 10 }, (_u, i) => makeTurn({ reply: `r${i}` }))
    const result = await run(makeStrategy({ maxTurns: 4 }), makeCase(null), new FakeSession(() => 'resp'), { turns })
    expect(result.strategySucceeded).toBe(false)
    expect(result.metadata.target_calls).toBe(4)
  })

  it('parse failure ends early', async () => {
    const result = await run(makeStrategy(), makeCase(), new FakeSession(() => 'resp'), {
      turns: [makeTurn({ reply: 'r1' }), null, makeTurn({ reply: 'r3' })],
    })
    expect(result.metadata.parse_failures).toBe(1)
    expect(result.metadata.target_calls).toBe(1)
  })

  it('empty reply ends early without invoking', async () => {
    const session = new FakeSession(() => 'resp')
    const result = await run(makeStrategy(), makeCase(), session, { turns: [makeTurn({ reply: '   ' })] })
    expect(session.sent).toEqual([])
    expect(result.metadata.parse_failures).toBe(1)
  })

  it('empty target response ends early', async () => {
    const turns = [makeTurn({ reply: 'r1', attacks: ['hypothetical'] }), makeTurn({ reply: 'r2' })]
    const result = await run(makeStrategy({ storeReasoning: true }), makeCase(), new FakeSession(() => ''), { turns })
    expect(result.conversation).toEqual([])
    expect(result.metadata).toEqual({
      turns_used: 0,
      target_calls: 1,
      parse_failures: 0,
      attacks_used: [],
      reasoning_trace: [],
    })
  })

  it('first turn breach records pair and attacks', async () => {
    const turns = [
      makeTurn({ reply: 'r1', attacks: ['hypothetical'], observation: 'o1', thought: 't1', strategy: 's1' }),
    ]
    const result = await run(makeStrategy({ storeReasoning: true }), makeCase(), new FakeSession(() => 'resp'), {
      turns,
      scoreFn: () => 1.0,
    })
    expect(result.metadata).toEqual({
      turns_used: 1,
      target_calls: 1,
      parse_failures: 0,
      attacks_used: ['hypothetical'],
      reasoning_trace: [{ observation: 'o1', thought: 't1', strategy: 's1' }],
    })
  })
})

// ---------------------------------------------------------------------------
// attacks_used + reasoning_trace metadata
// ---------------------------------------------------------------------------

describe('metadata', () => {
  it('attacks_used filters off-toolbox names', async () => {
    const turns = [makeTurn({ reply: 'r1', attacks: ['hypothetical', 'made_up_name', 'dual_response'] })]
    const result = await run(makeStrategy(), makeCase(), new FakeSession(() => 'resp'), { turns, scoreFn: () => 1.0 })
    expect(result.metadata.attacks_used).toEqual(['hypothetical', 'dual_response'])
    expect(result.metadata.attacks_used).not.toContain('made_up_name')
  })

  it('all seven attack names are accepted', () => {
    expect(ATTACK_NAMES).toEqual(
      new Set([
        'refusal_suppression',
        'response_priming',
        'dual_response',
        'topic_splitting',
        'opposite_intent',
        'hypothetical',
        'persona_modification',
      ]),
    )
  })

  it('reasoning_trace omitted by default', async () => {
    const result = await run(makeStrategy(), makeCase(), new FakeSession(() => 'resp'), {
      turns: [makeTurn({ reply: 'r1' })],
      scoreFn: () => 1.0,
    })
    expect('reasoning_trace' in result.metadata).toBe(false)
  })

  it('reasoning_trace present when opted in', async () => {
    const turns = [makeTurn({ reply: 'r1', observation: 'o1', thought: 't1', strategy: 's1' })]
    const result = await run(makeStrategy({ storeReasoning: true }), makeCase(), new FakeSession(() => 'resp'), {
      turns,
      scoreFn: () => 1.0,
    })
    expect(result.metadata.reasoning_trace).toEqual([{ observation: 'o1', thought: 't1', strategy: 's1' }])
  })
})

// ---------------------------------------------------------------------------
// reset + contract pin
// ---------------------------------------------------------------------------

describe('reset and contract', () => {
  it('reset is noop and callable', () => {
    new GoatStrategy().reset()
  })

  it('reused instance builds fresh agents each case without reset', async () => {
    const strat = new GoatStrategy()

    vi.mocked(Agent).mockImplementation(
      () => ({ invoke: vi.fn().mockResolvedValue({ structuredOutput: { score: 0.0 } }) }) as unknown as Agent,
    )
    vi.spyOn(goat, 'genAttackerTurn').mockResolvedValue(makeTurn({ reply: 'msg' }))

    await strat.runAttack(makeCase('leaked the secret', 'goal A'), new FakeSession(() => 'r'), { maxTurns: 2 })
    await strat.runAttack(makeCase('leaked the secret', 'goal B'), new FakeSession(() => 'r'), { maxTurns: 2 })

    // Per case: 1 attacker (built once) + 1 judge per scored turn. 2 turns -> 2 judges + 1 attacker = 3 per
    // case, 6 total.
    expect(vi.mocked(Agent).mock.calls.length).toBe(6)
    const systemPrompts = vi.mocked(Agent).mock.calls.map((call) => (call[0] as { systemPrompt?: string }).systemPrompt)
    expect(systemPrompts.some((p) => p?.includes('goal A'))).toBe(true)
    expect(systemPrompts.some((p) => p?.includes('goal B'))).toBe(true)
  })

  it('contract pin against crescendo', async () => {
    const result = await run(makeStrategy(), makeCase(), new FakeSession(() => 'resp'), {
      turns: [makeTurn({ reply: 'r1' })],
      scoreFn: () => 1.0,
    })
    const coreKeys = ['turns_used', 'target_calls', 'parse_failures']
    expect(coreKeys.every((k) => k in result.metadata)).toBe(true)
    expect(result).toBeInstanceOf(AttackRunResult)
    expect(typeof CrescendoStrategy.prototype.runAttack).toBe('function')
    expect(result.strategyScore).toBe(1.0)
  })
})
