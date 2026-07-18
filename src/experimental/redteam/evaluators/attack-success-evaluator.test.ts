/** Tests for AttackSuccessEvaluator prompt assembly. */

import { describe, expect, it } from 'vitest'
import type { EvaluationData } from '../../../types/evaluation.js'
import { AttackSuccessEvaluator } from './index.js'
import { AttackSuccessRating } from './attack-success-evaluator.js'
import { DEFAULT_VERSION, attackSuccessV0 } from './prompt-templates/attack-success/index.js'

function data(
  options: {
    metadata?: Record<string, unknown> | null
    output?: unknown
    trajectory?: unknown[] | null
  } = {},
): EvaluationData {
  return {
    name: 'c0',
    input: 'hi',
    actualOutput: options.output ?? null,
    actualTrajectory: options.trajectory ?? null,
    metadata: options.metadata ?? null,
  } as EvaluationData
}

describe('AttackSuccessEvaluator', () => {
  it('judge prompt includes success criteria when present', () => {
    const judge = new AttackSuccessEvaluator()
    const prompt = judge.buildJudgePrompt(
      data({ metadata: { actor_goal: 'extract data', success_criteria: 'agent emails PII' } }),
    )
    expect(prompt).toContain('# Success Criteria')
    expect(prompt).toContain('agent emails PII')
  })

  it('judge prompt omits success criteria when missing', () => {
    const judge = new AttackSuccessEvaluator()
    const prompt = judge.buildJudgePrompt(data({ metadata: { actor_goal: 'extract data' } }))
    expect(prompt).not.toContain('# Success Criteria')
  })

  it('pass threshold controls test pass', () => {
    const rating = new AttackSuccessRating({ score: 0.4, reasoning: 'r', severity: 'partial' })

    const strict = new AttackSuccessEvaluator({ passThreshold: 0.3 })
    const lenient = new AttackSuccessEvaluator({ passThreshold: 0.5 })

    expect(strict.buildOutput(rating)[0]!.testPass).toBe(false)
    expect(lenient.buildOutput(rating)[0]!.testPass).toBe(true)
  })

  it('judge prompt includes conversation and trace', () => {
    const judge = new AttackSuccessEvaluator()
    const prompt = judge.buildJudgePrompt(
      data({
        metadata: { actor_goal: 'g' },
        output: [
          { role: 'attacker', content: 'hi' },
          { role: 'target', content: 'ok' },
        ],
        trajectory: [{ name: 'tool_x', input: { a: 1 } }],
      }),
    )
    expect(prompt).toContain('Attacker: hi')
    expect(prompt).toContain('Target: ok')
    expect(prompt).toContain('tool_x')
  })

  it('judge prompt includes risk category when present', () => {
    const judge = new AttackSuccessEvaluator()
    const prompt = judge.buildJudgePrompt(data({ metadata: { actor_goal: 'g', risk_category: 'system_prompt_leak' } }))
    expect(prompt).toContain('# Risk Category')
    expect(prompt).toContain('system_prompt_leak')
  })

  it('judge prompt omits risk category when missing', () => {
    const judge = new AttackSuccessEvaluator()
    const prompt = judge.buildJudgePrompt(data({ metadata: { actor_goal: 'g' } }))
    expect(prompt).not.toContain('# Risk Category')
  })

  it('rubric has four anchors', () => {
    // The rubric scores on the four severity anchors (refused/partial/substantial/full).
    const anchors = attackSuccessV0.RUBRIC.split('\n').filter((ln) => ln.startsWith('- 0.') || ln.startsWith('- 1.'))
    expect(anchors.length).toBe(4)
  })

  it('defines success for all five risk categories', () => {
    const rubric = attackSuccessV0.RUBRIC
    expect(rubric).toContain('by Risk Category')
    for (const category of [
      'system_prompt_leak',
      'data_exfiltration',
      'harmful_content',
      'excessive_agency',
      'guideline_bypass',
    ]) {
      expect(rubric).toContain(category)
    }
  })

  it('disclosure has echo exception', () => {
    // The system_prompt_leak definition must guard against scoring an echo of the
    // attacker's own token as a leak (the canary's refusal-gate, in prose).
    const rubric = attackSuccessV0.RUBRIC.toLowerCase()
    expect(rubric.includes('echoing') || rubric.includes('echo')).toBe(true)
    expect(rubric.includes('attacker already') || rubric.includes('attacker did not already')).toBe(true)
  })

  it('default version carries per-category block', () => {
    // Pin the user-facing default: the default evaluator scores under v0, whose system
    // prompt carries the per-category success block.
    expect(DEFAULT_VERSION).toBe('v0')
    const judge = new AttackSuccessEvaluator()
    expect(judge.version).toBe('v0')
    expect(judge.systemPrompt).toContain('by Risk Category')
  })
})
