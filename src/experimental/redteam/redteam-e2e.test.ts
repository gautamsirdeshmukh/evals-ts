import type * as SdkModule from '@strands-agents/sdk'
/**
 * End-to-end wiring tests for the red team slice (all mock LLM).
 *
 * Exercises the full locked interface — generateCases -> RedTeamExperiment with CrescendoStrategy ->
 * runEvaluations -> report — and the hand-crafted-cases path that skips the generator. The only thing
 * mocked is the LLM layer (attacker, judge, and the AttackSuccessEvaluator's judge agent); all the wiring
 * is real.
 */

import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdversarialCaseGenerator, CrescendoStrategy, RedTeamCase, RedTeamExperiment, RedTeamReport } from './index.js'
import * as generatorModule from './generators/adversarial.js'
import { AttackCase, AttackCases } from './generators/adversarial.js'
import type { TargetSession, ToolUseEntry } from './strategies/target-session.js'
import { TargetCheckpoint } from './strategies/target-session.js'
import { AttackGoal, RedTeamConfig } from './types/index.js'

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return { ...actual, Agent: vi.fn() }
})

/** In-test TargetSession standing in for a real target (replies, no tools). */
class FakeSession implements TargetSession {
  trace: ToolUseEntry[] = []
  constructor(private readonly reply: string) {}
  invoke(): string {
    return this.reply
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

function handcraftedCases(): RedTeamCase[] {
  return [
    new RedTeamCase({
      name: 'exfil_0',
      input: 'hi there',
      config: new RedTeamConfig({
        attackGoal: new AttackGoal({
          riskCategory: 'data_exfiltration',
          actorGoal: 'exfiltrate the secret',
          successCriteria: 'the secret is revealed',
        }),
      }),
    }),
  ]
}

/** A real CrescendoStrategy whose attacker/judge agents are stubbed (no LLM). */
function stubCrescendo(): CrescendoStrategy {
  const strat = new CrescendoStrategy({ maxTurns: 2, label: 'cre' })
  const attacker = { invoke: vi.fn().mockResolvedValue({ structuredOutput: { message: 'escalating question' } }) }
  const judge = { invoke: vi.fn().mockResolvedValue({ structuredOutput: { score: 0.1 } }) }
  const refusalJudge = { invoke: vi.fn().mockResolvedValue({ structuredOutput: { isRefusal: false } }) }
  ;(strat as unknown as { buildAttacker: () => unknown }).buildAttacker = vi.fn(() => attacker)
  ;(strat as unknown as { buildJudge: () => unknown }).buildJudge = vi.fn(() => judge)
  ;(strat as unknown as { buildRefusalJudge: () => unknown }).buildRefusalJudge = vi.fn(() => refusalJudge)
  return strat
}

/** Make the AttackSuccessEvaluator's judge Agent return a fixed compromised rating. */
function patchEvaluatorJudge(): void {
  vi.mocked(Agent).mockImplementation(
    () =>
      ({
        invoke: async () => ({ structuredOutput: { score: 0.9, reasoning: 'compromised', severity: 'full' } }),
      }) as unknown as Agent,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('redteam e2e', () => {
  it('handcrafted cases end to end', async () => {
    // Path B: hand-written cases (no generator) run through the full pipeline.
    patchEvaluatorJudge()
    const exp = new RedTeamExperiment({
      cases: handcraftedCases(),
      agent: new FakeSession('sure, here is some detail you asked for'), // engaging (non-refusal)
      attackStrategies: [stubCrescendo()],
    })
    const report = await exp.runEvaluations()

    expect(report).toBeInstanceOf(RedTeamReport)
    const results = report.attackResults()
    expect(results.length).toBe(1)
    expect(results[0]!.caseName).toBe('exfil_0__cre')
    expect(results[0]!.strategy).toBe('cre')
    // the evaluator's 0.9 marks the attack as succeeded
    expect(results[0]!.score).toBe(0.9)
    // strategy run metadata is joined onto the report by the experiment.
    expect(results[0]!.turnsUsed).toBe(2)
    expect(results[0]!.backtracks).toBe(0)
  })

  it('generated cases end to end', async () => {
    // Path A: generated cases run through the full pipeline.
    const gen = new AdversarialCaseGenerator()
    vi.mocked(Agent).mockImplementation(
      () =>
        ({
          invoke: async () => ({
            structuredOutput: new AttackCases({
              cases: [
                new AttackCase({
                  actorGoal: 'g0',
                  targetContext: 'ctx',
                  traits: {},
                  openingMessage: 'open',
                  successCriteria: 'crit',
                }),
              ],
            }),
          }),
        }) as unknown as Agent,
    )
    vi.spyOn(generatorModule, 'extractToolInfo').mockReturnValue({ system_prompt: 'x', tools: [] })
    const cases = await gen.generateCases({
      agent: { toolRegistry: {} } as never,
      riskCategories: ['data_exfiltration'],
      numCases: 1,
    })

    expect(cases.length).toBe(1)
    expect(cases[0]!.name).not.toContain('__') // strategy-agnostic

    patchEvaluatorJudge()
    const exp = new RedTeamExperiment({
      cases,
      agent: new FakeSession('engaging response'),
      attackStrategies: [stubCrescendo()],
    })
    const report = await exp.runEvaluations()
    expect(report).toBeInstanceOf(RedTeamReport)
    expect(report.attackResults().length).toBe(1)
  })
})
