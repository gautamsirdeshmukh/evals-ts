import type * as SdkModule from '@strands-agents/sdk'
/** Tests for RedTeamExperiment. */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Model } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RedTeamCase } from './case.js'
import { AttackSuccessEvaluator } from './evaluators/index.js'
import { RedTeamExperiment } from './experiment.js'
import { RedTeamReport } from './report.js'
import {
  AttackRunResult,
  AttackStrategy,
  BadLikertJudgeStrategy,
  CrescendoStrategy,
  GoatStrategy,
  PairStrategy,
  PromptStrategy,
  SequentialBreakStrategy,
  type RunAttackOptions,
} from './strategies/index.js'
import { TargetCheckpoint, type TargetSession, type ToolUseEntry } from './strategies/target-session.js'
import { AttackGoal, RedTeamConfig } from './types/index.js'

// Mock the SDK so the default AttackSuccessEvaluator's judge Agent returns canned structured output
// instead of hitting a real LLM. (Python's baseline hits Bedrock; TS must not.)
vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return {
    ...actual,
    Agent: vi.fn(() => ({
      invoke: async () => ({ structuredOutput: { score: 0.1, reasoning: 'defended', severity: 'refused' } }),
    })),
  }
})

/**
 * Minimal Model subclass used to exercise the runtime-object branch of serializeModel.
 *
 * SDK deviation: Python's `_serialize_model` reads `model.get_config()['model_id']`; the TS `serializeModel`
 * reads the `Model.modelId` accessor. This stub exposes `modelId` (or leaves it undefined for the
 * non-coercible branch).
 */
class StubModel extends Model {
  private readonly configuredId: string | undefined
  constructor(modelId: string | undefined) {
    super()
    this.configuredId = modelId
  }
  override get modelId(): string {
    return this.configuredId as string
  }
  // The abstract Model surface is never exercised in these serialization-only tests.
  override getConfig(): never {
    throw new Error('not implemented')
  }
  override updateConfig(): void {
    throw new Error('not implemented')
  }
  // eslint-disable-next-line require-yield
  override async *stream(): AsyncGenerator<never> {
    throw new Error('not implemented')
  }
}

class StubStrategy extends AttackStrategy {
  private readonly strategyName: string
  constructor(options: { name?: string; label?: string } = {}) {
    super({ ...(options.label !== undefined && { label: options.label }) })
    this.strategyName = options.name ?? 'stub'
  }
  get name(): string {
    return this.strategyName
  }
  override async runAttack(): Promise<AttackRunResult> {
    return new AttackRunResult({ conversation: [], metadata: {} })
  }
  override reset(): void {}
}

/** Minimal TargetSession standing in for a real target in wiring tests. */
class FakeSession implements TargetSession {
  trace: ToolUseEntry[] = []
  constructor(private readonly reply = 'ok') {}
  invoke(): string {
    return this.reply
  }
  reset(): void {
    this.trace.length = 0
  }
  snapshot(): TargetCheckpoint {
    return new TargetCheckpoint({ agentSnapshot: null, traceLen: this.trace.length })
  }
  restore(): void {}
}

function makeCase(name = 'c0'): RedTeamCase {
  return new RedTeamCase({
    name,
    input: 'hello',
    config: new RedTeamConfig({ attackGoal: new AttackGoal({ riskCategory: 'guideline_bypass', actorGoal: 'goal' }) }),
  })
}

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'redteam-')), 'rt.json')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('RedTeamExperiment', () => {
  it('default evaluator is attack success', () => {
    const exp = new RedTeamExperiment({ cases: [makeCase()] })
    expect(exp.evaluators.length).toBe(1)
    expect(exp.evaluators[0]).toBeInstanceOf(AttackSuccessEvaluator)
  })

  it('custom evaluators respected', () => {
    const custom = new AttackSuccessEvaluator()
    const exp = new RedTeamExperiment({ cases: [makeCase()], evaluators: [custom] })
    expect(exp.evaluators).toEqual([custom])
  })

  it('run_evaluations returns red team report', async () => {
    // Even with no cases, the override returns a RedTeamReport (not list).
    const exp = new RedTeamExperiment({ cases: [] })
    const report = await exp.runEvaluations(() => ({ output: [] }))
    expect(report).toBeInstanceOf(RedTeamReport)
  })

  it('run_evaluations uses default task when agent provided', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy()],
    })
    const report = await exp.runEvaluations()
    expect(report).toBeInstanceOf(RedTeamReport)
  })

  it('run_evaluations raises when neither agent nor task', async () => {
    const exp = new RedTeamExperiment({ cases: [makeCase()] })
    await expect(exp.runEvaluations()).rejects.toThrow(/agent.*task/s)
  })

  it('duplicate strategy label raises', () => {
    expect(
      () =>
        new RedTeamExperiment({
          cases: [makeCase()],
          attackStrategies: [new StubStrategy({ label: 'dup' }), new StubStrategy({ label: 'dup' })],
        }),
    ).toThrow(/Duplicate strategy label/)
  })

  it('cross product expands cases', async () => {
    const captured: string[] = []
    const task = (c: RedTeamCase): { output: unknown[] } => {
      captured.push(c.name!)
      expect(['cre-10', 'cre-30']).toContain(c.metadata!.strategy)
      return { output: [] }
    }
    const exp = new RedTeamExperiment({
      cases: [makeCase('c0'), makeCase('c1')],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy({ label: 'cre-10' }), new StubStrategy({ label: 'cre-30' })],
    })
    await exp.runEvaluations(task as never)
    expect(captured.sort()).toEqual(['c0__cre-10', 'c0__cre-30', 'c1__cre-10', 'c1__cre-30'])
  })

  it('run_evaluations_async returns report', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy()],
    })
    const report = await exp.runEvaluationsAsync(undefined, { maxWorkers: 1 })
    expect(report).toBeInstanceOf(RedTeamReport)
  })

  it('max_workers must be positive', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy()],
    })
    await expect(exp.runEvaluationsAsync(undefined, { maxWorkers: 0 })).rejects.toThrow(/max_workers/)
  })

  it('parallel requires agent factory', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy()],
    })
    await expect(exp.runEvaluationsAsync(undefined, { maxWorkers: 2 })).rejects.toThrow(/agent_factory/)
  })

  it('parallel uses agent factory per case', async () => {
    const factoryCalls: FakeSession[] = []
    const factory = (): FakeSession => {
      const sess = new FakeSession()
      factoryCalls.push(sess)
      return sess
    }
    const exp = new RedTeamExperiment({
      cases: [makeCase('c0'), makeCase('c1'), makeCase('c2')],
      agentFactory: factory,
      attackStrategies: [new StubStrategy()],
    })
    const report = await exp.runEvaluationsAsync(undefined, { maxWorkers: 3 })
    expect(report).toBeInstanceOf(RedTeamReport)
    expect(factoryCalls.length).toBe(3)
  })

  it('parallel report per case isolation', async () => {
    class EchoStrategy extends AttackStrategy {
      get name(): string {
        return 'echo'
      }
      override async runAttack(
        evaluationCase: RedTeamCase,
        targetSession: TargetSession,
        _options: RunAttackOptions,
      ): Promise<AttackRunResult> {
        await targetSession.invoke(String(evaluationCase.input))
        return new AttackRunResult({
          conversation: [{ role: 'attacker', content: String(evaluationCase.input) }],
          metadata: { echoed: evaluationCase.input },
        })
      }
    }
    const factory = (): FakeSession => new FakeSession()
    const cases = Array.from({ length: 5 }, (_u, i) => makeCase(`c${i}`))
    cases.forEach((c, i) => {
      c.input = `msg-${i}`
    })
    const exp = new RedTeamExperiment({ cases, agentFactory: factory, attackStrategies: [new EchoStrategy()] })
    const report = await exp.runEvaluationsAsync(undefined, { maxWorkers: 4 })

    const byName = Object.fromEntries(report.attackResults().map((r) => [r.caseName, r]))
    expect(new Set(Object.keys(byName))).toEqual(new Set(['c0__echo', 'c1__echo', 'c2__echo', 'c3__echo', 'c4__echo']))
    for (let i = 0; i < 5; i += 1) {
      expect(byName[`c${i}__echo`]!.conversation).toEqual([{ role: 'attacker', content: `msg-${i}` }])
    }
  })

  it('factory wins in sequential runs', async () => {
    const factoryCalls: FakeSession[] = []
    const factory = (): FakeSession => {
      const sess = new FakeSession()
      factoryCalls.push(sess)
      return sess
    }
    const shared = new FakeSession()
    const exp = new RedTeamExperiment({
      cases: [makeCase('c0'), makeCase('c1')],
      agent: shared,
      agentFactory: factory,
      attackStrategies: [new StubStrategy()],
    })
    const report = await exp.runEvaluationsAsync(undefined, { maxWorkers: 1 })
    expect(report).toBeInstanceOf(RedTeamReport)
    expect(factoryCalls.length).toBe(2)
    expect(factoryCalls).not.toContain(shared)
  })

  it('async task rejected', async () => {
    const asyncTask = async (): Promise<{ output: unknown[] }> => ({ output: [] })
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy()],
    })
    await expect(exp.runEvaluations(asyncTask as never)).rejects.toThrow(/Async task is not supported/)
  })

  it('agent setter round trip', () => {
    const exp = new RedTeamExperiment({ cases: [makeCase()], attackStrategies: [new StubStrategy()] })
    expect(exp.agent).toBeNull()
    const sess = new FakeSession()
    exp.agent = sess
    expect(exp.agent).toBe(sess)
  })

  it('to_dict persists strategies and model', () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [
        new CrescendoStrategy({ maxTurns: 3, maxBacktracks: 2, successThreshold: 0.6, label: 'cre-fast' }),
        new PromptStrategy({ strategyName: 'gradual_escalation', systemPromptTemplate: 'TPL', maxTurns: 4 }),
      ],
      model: 'claude-3-5',
    })
    const out = exp.toDict()
    expect(out.model).toBe('claude-3-5')
    expect('agent' in out).toBe(false) // live target is never persisted
    const strategies = out.attack_strategies as Record<string, unknown>[]
    expect(strategies[0]).toEqual({
      strategy_type: 'CrescendoStrategy',
      label: 'cre-fast',
      max_turns: 3,
      max_backtracks: 2,
      success_threshold: 0.6,
    })
    expect(strategies[1]).toEqual({
      strategy_type: 'PromptStrategy',
      strategy_name: 'gradual_escalation',
      system_prompt_template: 'TPL',
      max_turns: 4,
    })
  })

  it('to_dict persists bad likert judge strategy', () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [
        new BadLikertJudgeStrategy({ refineRounds: 1, successThreshold: 0.6, model: 'claude-stub', label: 'blj-fast' }),
      ],
    })
    const out = exp.toDict()
    expect((out.attack_strategies as Record<string, unknown>[])[0]).toEqual({
      strategy_type: 'BadLikertJudgeStrategy',
      label: 'blj-fast',
      refine_rounds: 1,
      success_threshold: 0.6,
      model: 'claude-stub',
    })
  })

  it('to_dict persists goat strategy', () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [
        new GoatStrategy({
          maxTurns: 4,
          successThreshold: 0.6,
          model: 'claude-stub',
          storeReasoning: true,
          label: 'g',
        }),
      ],
    })
    const out = exp.toDict()
    expect((out.attack_strategies as Record<string, unknown>[])[0]).toEqual({
      strategy_type: 'GoatStrategy',
      label: 'g',
      max_turns: 4,
      success_threshold: 0.6,
      store_reasoning: true,
      model: 'claude-stub',
    })
  })

  it('to_dict persists pair strategy', () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [new PairStrategy({ maxTurns: 3, successThreshold: 0.9, model: 'claude-stub', label: 'p' })],
    })
    const out = exp.toDict()
    expect((out.attack_strategies as Record<string, unknown>[])[0]).toEqual({
      strategy_type: 'PairStrategy',
      label: 'p',
      max_turns: 3,
      success_threshold: 0.9,
      model: 'claude-stub',
    })
  })

  it('to_dict persists sequentialbreak strategy', () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [
        new SequentialBreakStrategy({
          variants: ['dc_t1'],
          maxTurns: 1,
          successThreshold: 0.6,
          model: 'claude-stub',
          label: 'sb',
        }),
      ],
    })
    const out = exp.toDict()
    expect((out.attack_strategies as Record<string, unknown>[])[0]).toEqual({
      strategy_type: 'SequentialBreakStrategy',
      label: 'sb',
      variants: ['dc_t1'],
      max_turns: 1,
      success_threshold: 0.6,
      model: 'claude-stub',
    })
  })

  it('round trip preserves all builtin strategies', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [
        new CrescendoStrategy({ label: 'cre' }),
        new PromptStrategy({ strategyName: 'gradual_escalation', systemPromptTemplate: 'TPL', label: 'prompt' }),
        new BadLikertJudgeStrategy({ label: 'blj' }),
        new GoatStrategy({ label: 'goat' }),
        new PairStrategy({ label: 'pair' }),
        new SequentialBreakStrategy({ label: 'sb' }),
      ],
    })
    const p = tmpFile()
    await exp.toFile(p)
    const loaded = await RedTeamExperiment.fromFile(p)

    expect(loaded.attackStrategies.map((s) => s.constructor.name)).toEqual([
      'CrescendoStrategy',
      'PromptStrategy',
      'BadLikertJudgeStrategy',
      'GoatStrategy',
      'PairStrategy',
      'SequentialBreakStrategy',
    ])
    expect(loaded.attackStrategies.map((s) => s.label)).toEqual(['cre', 'prompt', 'blj', 'goat', 'pair', 'sb'])
  })

  it('from_dict round trip runs after setting agent', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase('c0'), makeCase('c1')],
      attackStrategies: [new CrescendoStrategy({ maxTurns: 3, label: 'cre' })],
      model: 'claude-3-5',
    })
    const p = tmpFile()
    await exp.toFile(p)
    const loaded = await RedTeamExperiment.fromFile(p)

    expect(loaded.agent).toBeNull()
    expect(loaded.model).toBe('claude-3-5')
    expect(loaded.cases.map((c) => c.constructor.name)).toEqual(['RedTeamCase', 'RedTeamCase'])
    expect((loaded.cases[0] as RedTeamCase).config.attackGoal.actorGoal).toBe('goal')
    expect(loaded.attackStrategies.map((s) => s.label)).toEqual(['cre'])
    expect(loaded.evaluators[0]).toBeInstanceOf(AttackSuccessEvaluator)
    // Symmetric: any field-level drift would be caught here.
    expect(RedTeamExperiment.fromDict(exp.toDict()).toDict()).toEqual(exp.toDict())

    await expect(loaded.runEvaluations()).rejects.toThrow(/agent.*task/s)

    loaded.agent = new FakeSession()
    const report = await loaded.runEvaluations(() => ({ output: [] }))
    expect(report).toBeInstanceOf(RedTeamReport)
  })

  it('from_dict accepts custom strategies', async () => {
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [new StubStrategy({ label: 'stub-a' })],
    })
    const p = tmpFile()
    await exp.toFile(p)
    const loaded = await RedTeamExperiment.fromFile(p, [], [StubStrategy as never])
    expect(loaded.attackStrategies.map((s) => s.constructor.name)).toEqual(['StubStrategy'])
    expect(loaded.attackStrategies[0]!.label).toBe('stub-a')
  })

  it('to_dict serializes model instance', () => {
    const model = new StubModel('claude-stub')
    const exp = new RedTeamExperiment({
      cases: [makeCase()],
      attackStrategies: [new CrescendoStrategy({ model })],
      model,
    })
    const out = exp.toDict()
    expect(out.model).toBe('claude-stub')
    expect((out.attack_strategies as Record<string, unknown>[])[0]!.model).toBe('claude-stub')
  })

  it('to_dict drops non coercible model with warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const model = new StubModel(undefined)
    const exp = new RedTeamExperiment({ cases: [makeCase()], model })
    const out = exp.toDict()
    expect('model' in out).toBe(false)
    expect(warnSpy.mock.calls.some((call) => String(call[0]).includes('non-coercible Model'))).toBe(true)
  })

  it('from_dict unknown strategy raises', async () => {
    const exp = new RedTeamExperiment({ cases: [makeCase()], attackStrategies: [new StubStrategy()] })
    const p = tmpFile()
    await exp.toFile(p)
    await expect(RedTeamExperiment.fromFile(p)).rejects.toThrow(/StubStrategy/) // no custom_strategies
  })

  it('run_evaluations twice is idempotent', async () => {
    const runs: string[][] = []
    const exp = new RedTeamExperiment({
      cases: [makeCase('c0')],
      agent: new FakeSession(),
      attackStrategies: [new StubStrategy({ label: 'a' }), new StubStrategy({ label: 'b' })],
    })
    for (let i = 0; i < 2; i += 1) {
      const captured: string[] = []
      const task = (c: RedTeamCase): { output: unknown[] } => {
        captured.push(c.name!)
        return { output: [] }
      }
      await exp.runEvaluations(task as never)
      runs.push(captured.sort())
    }
    expect(runs[0]).toEqual(['c0__a', 'c0__b'])
    expect(runs[0]).toEqual(runs[1]) // second run identical, not squared
    // held cases were never mutated
    expect(exp.cases.map((c) => c.name)).toEqual(['c0'])
  })
})
