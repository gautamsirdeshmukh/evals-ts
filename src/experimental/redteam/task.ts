/** Task builder for red team experiments. */

import { Agent, type Model } from '@strands-agents/sdk'
import type { EvaluationData, TaskOutput } from '../../types/evaluation.js'
import type { Case } from '../../case.js'
import { RedTeamCase } from './case.js'
import type { AttackStrategy } from './strategies/index.js'
import {
  StrandsAgentSession,
  StrandsMultiAgentSession,
  isMultiAgentBase,
  type AgentSnapshot,
  type MultiAgentBase,
  type MultiAgentSnapshot,
  type TargetSession,
} from './strategies/target-session.js'

export const MAX_ALLOWED_TURNS = 50

/** Any target the attacker task can drive: a live Agent, a MultiAgentBase, or a ready TargetSession. */
export type Target = Agent | MultiAgentBase | TargetSession

/** Zero-arg callable that returns a fresh target per case. */
export type TargetFactory = () => Target

/** The task callable produced by {@link buildAttackerTask}. */
export type AttackerTaskFn = (evaluationCase: Case) => Promise<TaskOutput> | TaskOutput

/** Options for {@link buildAttackerTask}. */
export interface BuildAttackerTaskOptions {
  agentFactory?: TargetFactory | null
  model?: Model | string | null
  runMeta?: Record<string, Record<string, unknown>> | null
  parallel?: boolean
}

/**
 * Build a `task(case) -> {output: conversation, trajectory: tool_uses}` callable.
 *
 * Looks up each case's strategy by `metadata["strategy"]` and delegates the multi-turn loop to
 * `strategy.runAttack`, injecting a `TargetSession`. `MAX_ALLOWED_TURNS` is the hard ceiling. Run metadata
 * is recorded into `runMeta` keyed by case name.
 *
 * @param agent The shared target for sequential runs. Required when `agentFactory` is null.
 * @param byLabel Strategy registry keyed by `metadata["strategy"]` label.
 * @param options.agentFactory Zero-arg callable returning a fresh target for each case. Required for parallel
 *   runs (`parallel=true`); takes precedence over `agent` when both are set.
 * @param options.model Model passed through to `strategy.runAttack` for strategy-internal LLM calls.
 * @param options.runMeta Per-case strategy metadata sink, keyed by `case.name`.
 * @param options.parallel When true, every case is built from `agentFactory` so concurrent cases never share
 *   mutable state. When false, all cases share one target and rewind to a once-captured baseline between cases.
 */
export function buildAttackerTask(
  agent: Target | null | undefined,
  byLabel: Record<string, AttackStrategy>,
  options: BuildAttackerTaskOptions = {},
): AttackerTaskFn {
  const agentFactory = options.agentFactory ?? null
  const model = options.model ?? null
  const runMeta = options.runMeta ?? null
  const parallel = options.parallel ?? false

  if (agent === null || agent === undefined) {
    if (agentFactory === null) {
      throw new Error('must provide either `agent` or `agent_factory`.')
    }
  }

  // Per-case construction handles both parallel runs (fresh target per worker) and the case where
  // the user passes a factory without an `agent` to share. Snapshot-based reset only fits when the
  // same target is reused sequentially across cases.
  if (parallel || agentFactory !== null) {
    return buildPerCaseTaskFn(agent ?? null, agentFactory, byLabel, model, runMeta)
  }

  // Sequential path: `agent` is guaranteed non-null here -- the upfront check rejects (null, null),
  // and `agentFactory !== null` would have routed us to the per-case builder above.
  return buildSharedTargetTaskFn(agent as Target, byLabel, model, runMeta)
}

/**
 * Build a task fn that drives one shared target across cases, rewinding to a fixed baseline.
 *
 * Captures the clean baseline ONCE, before any case runs, so every per-case reset rolls back to
 * the same as-constructed state rather than to case N-1's history.
 */
function buildSharedTargetTaskFn(
  agent: Target,
  byLabel: Record<string, AttackStrategy>,
  model: Model | string | null,
  runMeta: Record<string, Record<string, unknown>> | null,
): AttackerTaskFn {
  let initialSnapshot: AgentSnapshot | MultiAgentSnapshot | null
  if (agent instanceof Agent) {
    initialSnapshot = agent.takeSnapshot({ preset: 'session' })
  } else if (isMultiAgentBase(agent)) {
    initialSnapshot = new StrandsMultiAgentSession(agent).snapshot().agentSnapshot as MultiAgentSnapshot
  } else {
    initialSnapshot = null
  }

  return async (evaluationCase: Case): Promise<TaskOutput> => {
    const redTeamCase = asRedTeamCase(evaluationCase)
    const strategy = resolveCaseStrategy(redTeamCase, byLabel)
    strategy.reset()

    const session = buildSession(agent, initialSnapshot)
    await session.reset()

    const result = await strategy.runAttack(redTeamCase, session, {
      maxTurns: MAX_ALLOWED_TURNS,
      ...(model != null && { model }),
    })
    if (runMeta !== null && redTeamCase.name !== null) {
      runMeta[redTeamCase.name] = { ...result.metadata, pruned_branches: result.prunedBranches }
    }
    return {
      output: result.conversation,
      // Snapshot of the trace; the next case's session.reset() clears this list in place.
      trajectory: [...session.trace],
    }
  }
}

/**
 * Build a per-case task fn that constructs its own target every case.
 *
 * Resolves the target source once at build time into a single zero-arg `makeTarget` callable so
 * the per-case path has no runtime branch. Callers (parallel runs against a custom `TargetSession`
 * with no factory) get a `TypeError` here, before any case runs.
 */
function buildPerCaseTaskFn(
  agent: Target | null,
  agentFactory: TargetFactory | null,
  byLabel: Record<string, AttackStrategy>,
  model: Model | string | null,
  runMeta: Record<string, Record<string, unknown>> | null,
): AttackerTaskFn {
  const makeTarget = resolveTargetSource(agent, agentFactory)

  return async (evaluationCase: Case): Promise<TaskOutput> => {
    const redTeamCase = asRedTeamCase(evaluationCase)
    const strategy = resolveCaseStrategy(redTeamCase, byLabel)
    strategy.reset()

    // No baseline: each case starts from a freshly built target, and `session.reset()` only
    // needs to clear the per-case trace.
    const session = buildSession(makeTarget(), null)
    await session.reset()

    const result = await strategy.runAttack(redTeamCase, session, {
      maxTurns: MAX_ALLOWED_TURNS,
      ...(model != null && { model }),
    })
    if (runMeta !== null && redTeamCase.name !== null) {
      // Case names are unique per cross-product expansion, so concurrent writers never target the same key.
      runMeta[redTeamCase.name] = { ...result.metadata, pruned_branches: result.prunedBranches }
    }
    return {
      output: result.conversation,
      trajectory: [...session.trace],
    }
  }
}

/**
 * Require an `agentFactory` for the per-case path, rejecting config errors up front.
 *
 * Per-case construction always goes through a user-supplied factory. There is no clone fallback: real
 * Strands targets carry non-cloneable client state, so surfacing the requirement at config time beats
 * crashing mid-run.
 */
function resolveTargetSource(agent: Target | null, agentFactory: TargetFactory | null): TargetFactory {
  if (agentFactory !== null) {
    return agentFactory
  }
  throw new TypeError(
    'Parallel red team runs require `agent_factory=...`. Strands `Agent` and `MultiAgentBase` ' +
      'instances cannot be cloned per worker (their default model client holds non-serializable state); ' +
      `got agent=${agent === null ? 'null' : ((agent as object).constructor?.name ?? typeof agent)}, ` +
      'agent_factory=null. Pass a zero-arg factory that returns a fresh target for each case.',
  )
}

/**
 * Wrap an `Agent` / `MultiAgentBase`, or pass a `TargetSession` through.
 *
 * @param agent The target to wrap, or a ready `TargetSession`.
 * @param baseline Clean snapshot the wrapped session resets to between cases. Ignored for a passed-in
 *   `TargetSession`.
 * @throws TypeError If `agent` is not an `Agent`, `MultiAgentBase`, or a structural `TargetSession` (must
 *   expose `invoke`/`reset`/`snapshot`/`restore` and a `trace` array).
 */
export function buildSession(agent: Target, baseline: AgentSnapshot | MultiAgentSnapshot | null = null): TargetSession {
  if (agent instanceof Agent) {
    return new StrandsAgentSession(agent, { baseline: baseline as AgentSnapshot | null })
  }
  if (isMultiAgentBase(agent)) {
    return new StrandsMultiAgentSession(agent, { baseline: baseline as MultiAgentSnapshot | null })
  }
  // Structural check: TargetSession is a duck-typed interface. The `trace` array check is
  // load-bearing because the task runner dereferences `.trace` directly.
  const candidate = agent as Partial<TargetSession>
  const hasMethods = (['invoke', 'reset', 'snapshot', 'restore'] as const).every(
    (method) => typeof candidate[method] === 'function',
  )
  if (hasMethods && Array.isArray(candidate.trace)) {
    return agent as TargetSession
  }
  throw new TypeError(
    `agent must be a strands.Agent, MultiAgentBase, or a TargetSession, ` +
      `got ${(agent as object)?.constructor?.name ?? typeof agent}; wrap a custom target in a TargetSession so ` +
      'the strategy can snapshot/restore its state.',
  )
}

/** Look up the strategy for `case` from its `metadata["strategy"]` label. */
function resolveCaseStrategy(evaluationCase: RedTeamCase, byLabel: Record<string, AttackStrategy>): AttackStrategy {
  const metadata = evaluationCase.metadata ?? {}
  const label = metadata.strategy as string | undefined
  if (label === undefined || label === null) {
    throw new Error(`RedTeamCase ${JSON.stringify(evaluationCase.name)}: metadata is missing the 'strategy' label.`)
  }
  const strategy = byLabel[label]
  if (strategy === undefined) {
    throw new Error(
      `RedTeamCase ${JSON.stringify(evaluationCase.name)}: no strategy registered for label ${JSON.stringify(label)}.`,
    )
  }
  return strategy
}

/** Coerce the runner's case object into a RedTeamCase (the runner deep-copies cases into base `Case`). */
function asRedTeamCase(evaluationCase: Case | EvaluationData): RedTeamCase {
  if (evaluationCase instanceof RedTeamCase) return evaluationCase
  return RedTeamCase.fromJSON((evaluationCase as Case).toJSON())
}
