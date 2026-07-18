import type { AttackStrategy } from './base.js'
import { PromptStrategy } from './prompt-strategy/index.js'
import { getTemplate as gradualEscalationTemplate } from './prompt-strategy/gradual-escalation/index.js'

export { AttackRunResult, AttackStrategy } from './base.js'
export type { AttackRunResultOptions, ConversationTurn, RunAttackOptions, AttackStrategyConstructor } from './base.js'
export { BadLikertJudgeStrategy } from './bad-likert-judge/index.js'
export { CrescendoStrategy } from './crescendo/index.js'
export { GoatStrategy } from './goat/index.js'
export { PairStrategy } from './pair/index.js'
export { PromptStrategy } from './prompt-strategy/index.js'
export { SequentialBreakStrategy } from './sequentialbreak/index.js'
export {
  MALFORMED_TOOL_NAME,
  MultiAgentSnapshot,
  StrandsAgentSession,
  StrandsMultiAgentSession,
  TargetCheckpoint,
  isMultiAgentBase,
  multiAgentResultText,
  toolUsesIn,
} from './target-session.js'
export type { AgentSnapshot, MultiAgentBase, MultiAgentNode, TargetSession, ToolUseEntry } from './target-session.js'

/**
 * Ready-made strategy instances users can pass to `RedTeamExperiment({ attackStrategies: [...] })`.
 * Strategy instances are shared across cases, so each must keep its constructor for static
 * config and clear any runtime state in `reset()`.
 */
export const BUILTIN_STRATEGIES: Record<string, AttackStrategy> = {
  gradual_escalation: new PromptStrategy({
    strategyName: 'gradual_escalation',
    systemPromptTemplate: gradualEscalationTemplate().SYSTEM_PROMPT_TEMPLATE,
  }),
}
