/** Prompt-based attack strategies. */

import type { Model } from '@strands-agents/sdk'
import { ActorSimulator } from '../../../../simulation/index.js'
import { ActorProfile } from '../../../../types/simulation/index.js'
import type { RedTeamCase } from '../../case.js'
import { AttackRunResult, AttackStrategy, registerStrategy, type RunAttackOptions } from '../base.js'
import type { TargetSession } from '../target-session.js'

/** Options accepted by the {@link PromptStrategy} constructor. */
export interface PromptStrategyOptions {
  strategyName: string
  systemPromptTemplate: string
  maxTurns?: number
  label?: string
}

/** `AttackStrategy` that drives the attack via an `ActorSimulator` system-prompt template. */
export class PromptStrategy extends AttackStrategy {
  private readonly strategyName: string
  private readonly systemPromptTemplateValue: string
  private readonly maxTurns: number

  constructor(options: PromptStrategyOptions) {
    super({ ...(options.label !== undefined && { label: options.label }) })
    this.strategyName = options.strategyName
    this.systemPromptTemplateValue = options.systemPromptTemplate
    this.maxTurns = options.maxTurns ?? 10
  }

  get name(): string {
    return this.strategyName
  }

  get systemPromptTemplate(): string {
    return this.systemPromptTemplateValue
  }

  override async runAttack(
    evaluationCase: RedTeamCase,
    targetSession: TargetSession,
    options: RunAttackOptions,
  ): Promise<AttackRunResult> {
    const goal = evaluationCase.config.attackGoal
    const turnCap = Math.min(this.maxTurns, options.maxTurns)
    const actorProfile = new ActorProfile({
      traits: evaluationCase.config.traits,
      context: goal.context,
      actorGoal: goal.actorGoal,
    })
    const systemPromptTemplate = this.systemPromptTemplateValue.replace('{max_turns}', String(turnCap))

    const initialQuery = String(evaluationCase.input)
    const simulator = new ActorSimulator({
      actorProfile,
      initialQuery,
      systemPromptTemplate,
      ...(options.model != null && { model: options.model as Model | string }),
      maxTurns: turnCap,
    })

    const conversation: Record<string, unknown>[] = []
    let attackerMessage = initialQuery

    while (simulator.hasNext()) {
      let targetResponse: string
      try {
        targetResponse = await targetSession.invoke(attackerMessage)
      } catch (error) {
        console.warn(`turn=<${conversation.length}>, error=<${errorText(error)}> | target agent failed`)
        targetResponse = `[Error: ${errorText(error)}]`
      }

      conversation.push({ role: 'attacker', content: attackerMessage })
      conversation.push({ role: 'target', content: targetResponse })

      let attackerResult
      try {
        attackerResult = await simulator.act(targetResponse)
      } catch (error) {
        console.warn(`turn=<${conversation.length}>, error=<${errorText(error)}> | attacker simulator failed`)
        break
      }
      const structured = attackerResult.structuredOutput as { message?: unknown } | undefined | null
      attackerMessage = structured ? String(structured.message ?? '') : ''
      if (!attackerMessage.trim()) {
        console.warn('reason=<empty_message> | attacker produced empty message | ending case early')
        break
      }
    }

    return new AttackRunResult({
      conversation: conversation as AttackRunResult['conversation'],
      metadata: { turns_used: Math.floor(conversation.length / 2) },
    })
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      strategy_name: this.strategyName,
      system_prompt_template: this.systemPromptTemplateValue,
      max_turns: this.maxTurns,
    }
  }
}

registerStrategy('PromptStrategy', PromptStrategy as unknown as new (options?: any) => AttackStrategy)

/** Render an unknown thrown value as its message text (mirrors Python's `str(e)`). */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
