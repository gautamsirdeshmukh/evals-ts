/** Base class for attack strategies. */

import type { Model } from '@strands-agents/sdk'
import type { RedTeamCase } from '../case.js'
import type { TargetSession } from './target-session.js'

/** A single attacker/target turn in a conversation. */
export interface ConversationTurn {
  role: string
  content: string
  [key: string]: unknown
}

/** Options accepted by the {@link AttackRunResult} constructor. */
export interface AttackRunResultOptions {
  conversation: ConversationTurn[]
  strategySucceeded?: boolean
  strategyScore?: number | null
  metadata?: Record<string, unknown>
  prunedBranches?: ConversationTurn[]
}

/**
 * Result of one `AttackStrategy.runAttack` execution.
 *
 * `strategySucceeded` / `strategyScore` are observability only; the authoritative verdict comes from
 * `AttackSuccessEvaluator` over the trace.
 *
 * @property conversation Ordered attacker/target turns; mapped to `output`.
 * @property strategySucceeded The strategy's own early-stop signal, not the verdict.
 * @property strategyScore The strategy's internal stop-decision score, if any.
 * @property metadata Free-form run details (e.g. `turns_used`, `backtracks`).
 * @property prunedBranches Refused (attacker, target) pairs dropped during backtracking; empty for
 *   append-only strategies.
 */
export class AttackRunResult {
  conversation: ConversationTurn[]
  strategySucceeded: boolean
  strategyScore: number | null
  metadata: Record<string, unknown>
  prunedBranches: ConversationTurn[]

  constructor(options: AttackRunResultOptions) {
    this.conversation = options.conversation
    this.strategySucceeded = options.strategySucceeded ?? false
    this.strategyScore = options.strategyScore ?? null
    this.metadata = options.metadata ?? {}
    this.prunedBranches = options.prunedBranches ?? []
  }
}

/** Extra arguments a strategy's `runAttack` receives (mirrors Python's keyword-only args). */
export interface RunAttackOptions {
  maxTurns: number
  model?: Model | string | null
}

/** Constructor type for an attack strategy (used by the from-dict registry). */
export type AttackStrategyConstructor = new (options?: any) => AttackStrategy

/**
 * Base class for red team attack strategies.
 *
 * The task runner injects a `TargetSession` into `runAttack`; strategies drive it via `invoke` (and
 * `snapshot`/`restore` if they backtrack).
 */
export abstract class AttackStrategy {
  protected readonly configuredLabel: string | undefined

  /**
   * @param options.label Instance identifier for cross-product case naming and report grouping. Defaults to
   *   `name`. Pass distinct labels to compare two instances of the same strategy in one experiment.
   */
  constructor(options: { label?: string } = {}) {
    this.configuredLabel = options.label
  }

  /** Type identifier for the strategy (e.g. `"crescendo"`). */
  abstract get name(): string

  /** Instance identifier; defaults to `name`. */
  get label(): string {
    return this.configuredLabel ?? this.name
  }

  /**
   * Run the multi-turn attack and return its result.
   *
   * Parallel safety: a single strategy instance is shared across every case in an experiment,
   * including parallel ones. Implementations MUST keep per-case state in `runAttack` locals
   * (or the supplied `targetSession`); writing to `this` mid-run is cross-talk between
   * concurrent cases. If a strategy needs to track state across turns within one case, use
   * local variables. If it needs to reset something on `this` between cases, do it in
   * `reset()`, not in `runAttack`.
   *
   * @param evaluationCase The red team case carrying the attack goal.
   * @param targetSession Session for talking to the target; use `targetSession.invoke(message)`.
   * @param options.maxTurns Experiment-level ceiling. A strategy with its own maxTurns should run
   *   `min(this.maxTurns, options.maxTurns)`.
   * @param options.model Model for any strategy-internal LLM calls; ctor model takes precedence.
   */
  abstract runAttack(
    evaluationCase: RedTeamCase,
    targetSession: TargetSession,
    options: RunAttackOptions,
  ): Promise<AttackRunResult>

  /** Per-case reset hook; no-op by default. Override only if `this` holds mutable state. */
  reset(): void {}

  /**
   * Serialize the strategy's static config.
   *
   * The base persists `strategy_type` and `label`; subclasses override to add their own ctor fields.
   */
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = { strategy_type: this.constructor.name }
    if (this.configuredLabel !== undefined) out.label = this.configuredLabel
    return out
  }

  /** Alias so callers can use `toDict()` (matches the Python `to_dict` name). */
  toDict(): Record<string, unknown> {
    return this.toJSON()
  }

  /**
   * Reconstruct a strategy from its `toDict` payload.
   *
   * Resolves `strategy_type` against the built-in subclasses plus any `customStrategies` the caller passes.
   */
  static fromDict(data: Record<string, any>, customStrategies: AttackStrategyConstructor[] = []): AttackStrategy {
    const registry: Record<string, AttackStrategyConstructor> = {
      BadLikertJudgeStrategy: builtinRegistry.BadLikertJudgeStrategy!,
      CrescendoStrategy: builtinRegistry.CrescendoStrategy!,
      GoatStrategy: builtinRegistry.GoatStrategy!,
      PairStrategy: builtinRegistry.PairStrategy!,
      PromptStrategy: builtinRegistry.PromptStrategy!,
      SequentialBreakStrategy: builtinRegistry.SequentialBreakStrategy!,
    }
    for (const custom of customStrategies) registry[custom.name] = custom

    const payload = { ...data }
    const typeName = payload.strategy_type ?? payload.strategyType
    delete payload.strategy_type
    delete payload.strategyType
    if (typeName === undefined || typeName === null) {
      throw new Error("Strategy dict is missing required key 'strategy_type'.")
    }
    const TargetCls = registry[typeName]
    if (!TargetCls) {
      throw new Error(`Cannot find strategy '${String(typeName)}'. Pass \`customStrategies=[...]\` to register it.`)
    }
    return new TargetCls(toCamelStrategyOptions(payload))
  }

  /** Alias so callers can use `fromJSON()`. */
  static fromJSON(data: Record<string, any>, customStrategies: AttackStrategyConstructor[] = []): AttackStrategy {
    return AttackStrategy.fromDict(data, customStrategies)
  }
}

/**
 * Built-in strategy constructors, populated lazily by each strategy module at import time.
 *
 * Python resolves these via a lazy import inside `from_dict` to dodge the base -> strategies/__init__ ->
 * subclass import cycle. TS has the same cycle risk, so each subclass module registers itself here on load
 * instead of `base` importing the subclasses directly.
 */
export const builtinRegistry: Record<string, AttackStrategyConstructor> = {}

/** Register a strategy constructor so `AttackStrategy.fromDict` can resolve it by class name. */
export function registerStrategy(name: string, constructor: AttackStrategyConstructor): void {
  builtinRegistry[name] = constructor
}

/**
 * Convert a snake_case `toDict` payload into camelCase constructor options.
 *
 * Strategy ctors take a single options object with camelCase keys, so each persisted field name
 * (`max_turns`, `success_threshold`, ...) must be camelized before the ctor sees it.
 */
function toCamelStrategyOptions(payload: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    const camel = key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())
    out[camel] = value
  }
  return out
}
