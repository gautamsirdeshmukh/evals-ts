/**
 * Internal context storage for tracking the active chaos case.
 *
 * The ChaosPlugin reads the active case at hook time. The ChaosExperiment
 * sets and resets it around each case's task invocation.
 *
 * Python uses a ``contextvars.ContextVar``; the faithful Node.js equivalent is
 * an ``AsyncLocalStorage``, which gives the same semantics:
 * - Sequential execution (trivially correct)
 * - Async execution (each async continuation inherits the store from its parent)
 *
 * Python's imperative ``set(case)`` / ``reset(token)`` token API maps to
 * ``AsyncLocalStorage.enterWith`` + a manual stack of previous values, so the
 * plugin/experiment code can mirror Python's set/reset lifecycle exactly.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChaosCase } from './case.js'

/**
 * A ContextVar-like handle over an AsyncLocalStorage, exposing the same
 * ``get`` / ``set`` / ``reset`` surface as Python's ``contextvars.ContextVar``.
 *
 * ``set`` returns an opaque token capturing the previous value; ``reset``
 * restores the value captured by that token. ``run`` scopes a value for the
 * duration of a callback (used by the experiment's task wrapper so async work
 * inherits the correct case).
 */
class ChaosCaseContext {
  private readonly storage = new AsyncLocalStorage<{ case: ChaosCase | null }>()
  // Fallback holder for the imperative set/reset API when no async scope is active.
  private readonly root: { case: ChaosCase | null } = { case: null }

  private holder(): { case: ChaosCase | null } {
    return this.storage.getStore() ?? this.root
  }

  get(): ChaosCase | null {
    return this.holder().case
  }

  set(value: ChaosCase | null): { previous: ChaosCase | null } {
    const holder = this.holder()
    const token = { previous: holder.case }
    holder.case = value
    return token
  }

  reset(token: { previous: ChaosCase | null }): void {
    this.holder().case = token.previous
  }

  run<T>(value: ChaosCase, callback: () => T): T {
    return this.storage.run({ case: value }, callback)
  }
}

/** Module-level active-chaos-case handle (mirrors Python's ``_current_chaos_case``). */
export const currentChaosCase = new ChaosCaseContext()

/** Return the ChaosCase active in the current async context, if any. */
export function getCurrentChaosCase(): ChaosCase | undefined {
  return currentChaosCase.get() ?? undefined
}

/**
 * Run ``callback`` with ``evaluationCase`` as the active ChaosCase.
 *
 * Scopes the case for the duration of the callback (including any async work it
 * awaits) using AsyncLocalStorage, so concurrent workers each observe their own
 * active case. This is the async-safe analogue of Python's
 * ``token = set(case); try: ...; finally: reset(token)`` wrapper.
 */
export function withChaosCase<T>(evaluationCase: ChaosCase, callback: () => T): T {
  return currentChaosCase.run(evaluationCase, callback)
}
