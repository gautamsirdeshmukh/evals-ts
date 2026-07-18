/**
 * Synthesize a `(Case) => dict` from a resolved `--agent` target.
 *
 * The synthesized wrapper covers the single-agent, single-turn evaluation case:
 * attach a per-case OTel context (carrying `session.id` and any user-supplied
 * `--trace-attributes` as W3C Baggage), build a fresh agent via the resolved
 * factory callable, invoke it, capture finished spans, map them to a
 * `Session`, and return `{output, trajectory}`.
 *
 * A baggage-to-attribute SpanProcessor registered by
 * `StrandsEvalsTelemetry.setupInMemoryExporter` copies the baggage onto every
 * span emitted inside the context, so the mapper's per-session filter (in
 * `StrandsInMemorySessionMapper`) can split spans cleanly back to the
 * originating case under any concurrency setting.
 */

import { context as contextApi, propagation } from '@opentelemetry/api'
import type { Case } from '../case.js'
import { StrandsInMemorySessionMapper } from '../mappers/strands-in-memory-session-mapper.js'
import { StrandsEvalsTelemetry } from '../telemetry/index.js'
import type { TaskOutput } from '../types/evaluation.js'
import type { ResolvedEntryPoint } from './entrypoint.js'

/**
 * Invoke the resolved factory callable to produce a fresh agent.
 *
 * `classifyAgent` guarantees `entry.kind` is one of the two callable shapes —
 * instance and subclass shapes are rejected at resolution time.
 */
async function buildAgent(entry: ResolvedEntryPoint, evaluationCase: Case): Promise<unknown> {
  const kind = entry.kind
  const obj = entry.obj as (arg?: Case) => unknown
  if (kind === 'callable_no_arg') {
    return obj()
  }
  if (kind === 'callable_one_arg') {
    return obj(evaluationCase)
  }
  throw new Error(`unsupported entry-point kind for --agent: ${kind}`)
}

/**
 * Invoke an agent-like value with the case input. Supports the callable and
 * `.invoke(...)` shapes the CLI accepts.
 */
async function invokeAgent(agent: unknown, input: unknown): Promise<string> {
  if (typeof agent === 'function') {
    return String(await agent(input))
  }
  if (
    typeof agent === 'object' &&
    agent !== null &&
    'invoke' in agent &&
    typeof (agent as { invoke: unknown }).invoke === 'function'
  ) {
    return String(await (agent as { invoke(value: unknown): unknown }).invoke(input))
  }
  throw new TypeError('--agent factory did not return an invokable agent')
}

/**
 * Return a `taskFunction` suitable for `Experiment.runEvaluationsAsync`.
 *
 * @param entry A resolved `--agent` reference (already classified as one of the two callable shapes).
 * @param extraTraceAttributes User-supplied trace attributes from `--trace-attributes KEY=VALUE`.
 *   Set as baggage on the per-case context alongside the defaults `session.id` and
 *   `gen_ai.conversation.id`. User keys win on collision.
 *
 * Notes:
 *   Telemetry setup happens once at synthesis time. The in-memory exporter is shared across cases
 *   and is NOT cleared between calls — clearing would race with concurrent workers and silently
 *   drop spans. Every span emitted inside the per-case context is stamped with
 *   `session.id`/`gen_ai.conversation.id` by the baggage span processor, and
 *   `StrandsInMemorySessionMapper.mapToSession` filters by `session_id` so each case gets only its
 *   own spans regardless of `--max-workers`.
 */
export function synthesizeTaskFunction(
  entry: ResolvedEntryPoint,
  extraTraceAttributes: Record<string, unknown> | null = null,
): (evaluationCase: Case) => Promise<TaskOutput> {
  const extra = extraTraceAttributes ?? {}
  const telemetry = new StrandsEvalsTelemetry().setupInMemoryExporter()
  const mapper = new StrandsInMemorySessionMapper()

  return async (evaluationCase: Case): Promise<TaskOutput> => {
    const baggageEntries: Record<string, { value: string }> = {
      'session.id': { value: evaluationCase.sessionId },
      'gen_ai.conversation.id': { value: evaluationCase.sessionId },
    }
    for (const [key, value] of Object.entries(extra)) {
      baggageEntries[key] = { value: String(value) }
    }
    const baggage = propagation.createBaggage(baggageEntries)
    const activeContext = propagation.setBaggage(contextApi.active(), baggage)

    const output = await contextApi.with(activeContext, async () => {
      const agent = await buildAgent(entry, evaluationCase)
      return invokeAgent(agent, evaluationCase.input)
    })

    await telemetry.forceFlush()
    const spans = telemetry.inMemoryExporter.getFinishedSpans()
    const session = mapper.mapToSession(spans, evaluationCase.sessionId)

    return { output, trajectory: session }
  }
}
