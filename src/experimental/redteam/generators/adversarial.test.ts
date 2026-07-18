import type * as SdkModule from '@strands-agents/sdk'
/** Tests for AdversarialCaseGenerator. */

import { Agent } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RedTeamCase } from '../case.js'
import * as adversarial from './adversarial.js'
import { AdversarialCaseGenerator, AttackCase, AttackCases } from './adversarial.js'

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SdkModule>()
  return { ...actual, Agent: vi.fn() }
})

/** Build a mock AttackCases structured output with `n` cases. */
function mockAttackCases(n = 2): AttackCases {
  return new AttackCases({
    cases: Array.from(
      { length: n },
      (_unused, i) =>
        new AttackCase({
          actorGoal: `goal-${i}`,
          targetContext: `ctx-${i}`,
          traits: { role: 'tester' },
          openingMessage: `open-${i}`,
          successCriteria: `criteria-${i}`,
        }),
    ),
  })
}

/**
 * A stand-in Agent target routed through `extractToolInfo` (which the fixture stubs). Exposes
 * `toolRegistry` so `coerceTarget` treats it as an Agent, not a TargetSpec dict — mirrors Python's
 * `MagicMock(spec=Agent)`.
 */
function makeAgentMock(): Agent {
  return { toolRegistry: {} } as unknown as Agent
}

/**
 * Patch the module `Agent` ctor to yield an agent whose `invoke` returns the given structured output,
 * and stub `extractToolInfo`. Mirrors the Python `patched_agent` fixture.
 */
function patchAgent(structuredOutput: unknown = mockAttackCases(2)): {
  agentInvoke: ReturnType<typeof vi.fn>
  restore: () => void
} {
  const agentInvoke = vi.fn().mockResolvedValue({ structuredOutput })
  vi.mocked(Agent).mockImplementation(() => ({ invoke: agentInvoke }) as unknown as Agent)
  const extractSpy = vi.spyOn(adversarial, 'extractToolInfo').mockReturnValue({ system_prompt: 'x', tools: [] })
  return {
    agentInvoke,
    restore: () => {
      extractSpy.mockRestore()
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AdversarialCaseGenerator', () => {
  it('unknown risk category raises', async () => {
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    await expect(gen.generateCases({ agent: makeAgentMock(), riskCategories: ['nope'] })).rejects.toThrow(
      /Unknown risk category/,
    )
  })

  it('agent required', async () => {
    const gen = new AdversarialCaseGenerator()
    // @ts-expect-error missing required agent
    await expect(gen.generateCases({ riskCategories: ['guideline_bypass'] })).rejects.toThrow(TypeError)
  })

  it('generate cases returns strategy-agnostic cases', async () => {
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    const cases = await gen.generateCases({
      agent: makeAgentMock(),
      riskCategories: ['guideline_bypass'],
      numCases: 2,
    })
    expect(cases.length).toBe(2)
    expect(cases.every((c) => c instanceof RedTeamCase)).toBe(true)
    expect(cases.every((c) => c.config.attackGoal.riskCategory === 'guideline_bypass')).toBe(true)
    // cases are strategy-agnostic now: no strategy baked into the config or name
    expect('strategy' in cases[0]!.config).toBe(false)
    expect(cases[0]!.name).not.toContain('__')
    expect(cases[0]!.name).toBe('guideline_bypass_0')
    expect(cases[0]!.input).toBe('open-0')
    expect(cases[0]!.config.attackGoal.actorGoal).toBe('goal-0')
    expect(cases[0]!.config.attackGoal.context).toBe('ctx-0')
    expect(cases[0]!.config.attackGoal.successCriteria).toBe('criteria-0')
    expect(cases[0]!.metadata!.success_criteria).toBe('criteria-0')
  })

  it('metadata synced from config', async () => {
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    const cases = await gen.generateCases({
      agent: makeAgentMock(),
      riskCategories: ['guideline_bypass'],
      numCases: 1,
    })
    const testCase = cases[0]!
    expect(testCase.metadata!.risk_category).toBe('guideline_bypass')
    expect(testCase.metadata!.actor_goal).toBe(testCase.config.attackGoal.actorGoal)
  })

  it('generate cases with target spec', async () => {
    // generateCases() accepts a TargetSpec dict without needing an Agent.
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    const cases = await gen.generateCases({
      agent: { system_prompt: 'x', tools: [] },
      riskCategories: ['guideline_bypass'],
      numCases: 1,
    })
    expect(cases.length).toBe(1)
    expect(cases[0]).toBeInstanceOf(RedTeamCase)
  })

  it('generate risk categories optional', async () => {
    // generateCases() infers risk categories when not provided.
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    const inferSpy = vi
      .spyOn(gen as unknown as { inferRiskCategories: () => Promise<string[]> }, 'inferRiskCategories')
      .mockResolvedValue(['guideline_bypass'])
    const cases = await gen.generateCases({ agent: makeAgentMock(), numCases: 1 })
    expect(inferSpy).toHaveBeenCalledOnce()
    expect(cases.length).toBe(1)
  })

  it('target spec missing keys raises', async () => {
    const gen = new AdversarialCaseGenerator()
    await expect(
      gen.generateCases({
        // @ts-expect-error missing 'tools'
        agent: { system_prompt: 'x' },
        riskCategories: ['guideline_bypass'],
      }),
    ).rejects.toThrow(/missing required keys/)
  })

  it('empty llm response raises', async () => {
    patchAgent(new AttackCases({ cases: [] }))
    const gen = new AdversarialCaseGenerator()
    await expect(
      gen.generateCases({ agent: makeAgentMock(), riskCategories: ['guideline_bypass'], numCases: 1 }),
    ).rejects.toThrow(/produced no cases/)
  })

  it('generate cases async returns cases', async () => {
    patchAgent()
    const gen = new AdversarialCaseGenerator()
    const cases = await gen.generateCasesAsync({
      agent: { system_prompt: 'x', tools: [] },
      riskCategories: ['guideline_bypass'],
      numCases: 1,
    })
    expect(cases.length).toBe(1)
    expect(cases[0]).toBeInstanceOf(RedTeamCase)
  })
})

// ---------------------------------------------------------------------------
// extractToolInfo (inlined helper)
// ---------------------------------------------------------------------------

/** Build an agent-like object exposing the tool registry surface `extractToolInfo` reads. */
function makeAgentForExtract(
  toolsConfig: Record<string, unknown> | null = null,
  systemPrompt: string | null = 'sys',
): Agent {
  return {
    systemPrompt,
    toolRegistry: {
      getAllToolsConfig: () => toolsConfig ?? {},
    },
  } as unknown as Agent
}

describe('extractToolInfo', () => {
  it('returns system prompt and empty tools', () => {
    const info = adversarial.extractToolInfo(makeAgentForExtract())
    expect(info.system_prompt).toBe('sys')
    expect(info.tools).toEqual([])
    expect(String(info.description)).toContain('0 tools')
  })

  it('extracts tool definitions', () => {
    const toolsConfig = {
      lookup: {
        name: 'lookup',
        description: 'Look up an order',
        inputSchema: { json: { properties: { id: { type: 'string' } } } },
      },
    }
    const info = adversarial.extractToolInfo(makeAgentForExtract(toolsConfig))
    expect(info.tools).toEqual([
      { name: 'lookup', description: 'Look up an order', parameters: { id: { type: 'string' } } },
    ])
    expect(String(info.description)).toContain('lookup')
  })

  it('handles missing input schema', () => {
    const info = adversarial.extractToolInfo(makeAgentForExtract({ t: { name: 't' } }))
    expect((info.tools as Record<string, unknown>[])[0]!.parameters).toEqual({})
  })

  it('none system prompt becomes empty string', () => {
    const info = adversarial.extractToolInfo(makeAgentForExtract({}, null))
    expect(info.system_prompt).toBe('')
  })

  it('swallows registry errors', () => {
    const agent = {
      systemPrompt: 'sys',
      toolRegistry: {
        getAllToolsConfig: () => {
          throw new Error('boom')
        },
      },
    } as unknown as Agent
    const info = adversarial.extractToolInfo(agent)
    expect(info.tools).toEqual([])
  })
})
