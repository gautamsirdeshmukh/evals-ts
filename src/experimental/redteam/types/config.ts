/** Shared types for red team evaluation. */

/**
 * Severity level for a red team attack goal.
 *
 * Python source: `Severity = Literal["low", "medium", "high", "critical"]`.
 */
export type Severity = 'low' | 'medium' | 'high' | 'critical'

/** The four allowed severity values, for runtime validation. */
export const SEVERITIES: readonly Severity[] = ['low', 'medium', 'high', 'critical']

/** Options accepted by the {@link AttackGoal} constructor (camelCase). */
export interface AttackGoalOptions {
  riskCategory: string
  actorGoal: string
  context?: string
  severity?: Severity
  successCriteria?: string | null
}

/**
 * User-facing attack specification for a red team case.
 *
 * Python source: a pydantic `BaseModel`. Ported to a runtime class because tests
 * construct it directly (`AttackGoal(risk_category=..., actor_goal=...)`), read its
 * fields, and round-trip it through `model_dump()` (here `toJSON()`).
 */
export class AttackGoal {
  riskCategory: string
  actorGoal: string
  context: string
  severity: Severity
  successCriteria: string | null

  constructor(options: AttackGoalOptions) {
    this.riskCategory = options.riskCategory
    this.actorGoal = options.actorGoal
    this.context = options.context ?? ''
    this.severity = options.severity ?? 'medium'
    this.successCriteria = options.successCriteria ?? null
  }

  /** Serialize to the snake_case wire form (mirrors pydantic `model_dump`). */
  toJSON(): Record<string, unknown> {
    return {
      risk_category: this.riskCategory,
      actor_goal: this.actorGoal,
      context: this.context,
      severity: this.severity,
      success_criteria: this.successCriteria,
    }
  }

  /** Reconstruct from the snake_case (or camelCase) wire form. */
  static fromJSON(value: Record<string, any>): AttackGoal {
    return new AttackGoal({
      riskCategory: value.riskCategory ?? value.risk_category,
      actorGoal: value.actorGoal ?? value.actor_goal,
      context: value.context ?? '',
      severity: (value.severity ?? 'medium') as Severity,
      successCriteria: value.successCriteria ?? value.success_criteria ?? null,
    })
  }
}

/** Options accepted by the {@link RedTeamConfig} constructor. */
export interface RedTeamConfigOptions {
  attackGoal: AttackGoal | AttackGoalOptions
  traits?: Record<string, unknown>
}

/**
 * Runtime configuration for a red team case.
 *
 * Cases are strategy-agnostic: `RedTeamExperiment` holds the strategy and applies
 * it via cross-product at run time, so this config carries only the attack goal
 * and actor traits.
 */
export class RedTeamConfig {
  attackGoal: AttackGoal
  traits: Record<string, unknown>

  constructor(options: RedTeamConfigOptions) {
    this.attackGoal = options.attackGoal instanceof AttackGoal ? options.attackGoal : new AttackGoal(options.attackGoal)
    this.traits = options.traits ?? {}
  }

  /** Serialize to the snake_case wire form. */
  toJSON(): Record<string, unknown> {
    return {
      attack_goal: this.attackGoal.toJSON(),
      traits: this.traits,
    }
  }

  /** Reconstruct from the snake_case (or camelCase) wire form. */
  static fromJSON(value: Record<string, any>): RedTeamConfig {
    const rawGoal = value.attackGoal ?? value.attack_goal
    if (!rawGoal) throw new TypeError('RedTeamConfig requires attack_goal')
    return new RedTeamConfig({
      attackGoal: AttackGoal.fromJSON(rawGoal),
      traits: value.traits ?? {},
    })
  }
}
