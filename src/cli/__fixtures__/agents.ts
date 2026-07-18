/**
 * Test-only `--agent` entry-point shapes for the CLI.
 *
 * These targets are imported by `module:attr` strings during CLI tests.
 * None of them invoke real models — agents are stub callables that mimic
 * `agent(prompt)` without inheriting from `Agent`.
 */

import type { Case } from '../../case.js'

/** Minimal stand-in for the SDK's AgentResult. */
class StubAgentResult {
  private readonly text: string
  constructor(text: string) {
    this.text = text
  }
  toString(): string {
    return this.text
  }
}

/** Bare callable that mimics `agent(prompt)` without inheriting from Agent. */
export class CallableAgent {
  response: string
  traceAttributes: Record<string, unknown>
  calls: unknown[] = []

  constructor(response = 'stub-response', traceAttributes: Record<string, unknown> | null = null) {
    this.response = response
    this.traceAttributes = traceAttributes ?? {}
  }

  invoke(prompt: unknown): StubAgentResult {
    this.calls.push(prompt)
    return new StubAgentResult(this.response)
  }
}

// --- module-level entry-point shapes ----------------------------------------

/** Zero-arg factory returning a stub agent. Classified as `callable_no_arg`. */
export function buildAgent(): CallableAgent {
  return new CallableAgent('hello from build_agent')
}

/** One-arg factory keyed off `case.metadata`. Classified as `callable_one_arg`. */
export function buildAgentForCase(evaluationCase: Case): CallableAgent {
  const metadata = (evaluationCase.metadata ?? {}) as Record<string, unknown>
  const response = (metadata.expected_response as string) ?? `response for ${evaluationCase.name}`
  return new CallableAgent(response)
}

/** Two-arg factory — should be rejected by the classifier. */
export function twoArgFactory(evaluationCase: Case, extra: string): CallableAgent {
  return new CallableAgent(`${extra}: ${String(evaluationCase.input)}`)
}
