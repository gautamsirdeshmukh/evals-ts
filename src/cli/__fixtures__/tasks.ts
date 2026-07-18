/** Test-only `--task` entry-point shapes for the CLI. */

import type { Case } from '../../case.js'

/**
 * Deterministic `--task` callable.
 *
 * Echoes the case input, optionally pulling an override from metadata.
 */
export function answer(evaluationCase: Case): Record<string, unknown> {
  const metadata = (evaluationCase.metadata ?? {}) as Record<string, unknown>
  return { output: metadata.answer ?? `answered: ${String(evaluationCase.input)}` }
}

/** Returns a plain string (Experiment normalizes via the dict path). */
export function answerString(evaluationCase: Case): string {
  return `answered: ${String(evaluationCase.input)}`
}
