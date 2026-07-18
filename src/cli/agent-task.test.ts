/** Tests for `strands_evals.cli._agent_task`. */

import { context as contextApi, propagation } from '@opentelemetry/api'
import { describe, expect, test, vi } from 'vitest'
import { Case } from '../case.js'
import { Session } from '../types/trace.js'
import { buildAgent, buildAgentForCase } from './__fixtures__/agents.js'
import { synthesizeTaskFunction } from './agent-task.js'
import { classifyAgent, type ResolvedEntryPoint } from './entrypoint.js'

describe('agent-task', () => {
  test('test_synth_callable_no_arg_returns_output_and_session', async () => {
    const entry = classifyAgent(buildAgent, 'fixtures.agents:build_agent')
    const task = synthesizeTaskFunction(entry)

    const evaluationCase = new Case<string, string>({ name: 'c1', input: 'hello' })
    const result = await task(evaluationCase)

    expect(result.output).toBe('hello from build_agent')
    expect(result.trajectory).toBeInstanceOf(Session)
    expect((result.trajectory as Session).sessionId).toBe(evaluationCase.sessionId)
  })

  test('test_synth_callable_one_arg_receives_case', async () => {
    const entry = classifyAgent(buildAgentForCase, 'fixtures.agents:build_agent_for_case')
    const task = synthesizeTaskFunction(entry)

    const evaluationCase = new Case<string, string>({
      name: 'c1',
      input: 'hello',
      metadata: { expected_response: 'custom' },
    })
    const result = await task(evaluationCase)
    expect(result.output).toBe('custom')
  })

  test('test_synth_returns_session_keyed_to_case', async () => {
    // Each task call returns a Session whose session_id matches the case.
    const entry = classifyAgent(buildAgent, 'fixtures.agents:build_agent')
    const task = synthesizeTaskFunction(entry)

    const case1 = new Case<string, string>({ name: 'c1', input: 'q1' })
    const case2 = new Case<string, string>({ name: 'c2', input: 'q2' })

    const r1 = await task(case1)
    const r2 = await task(case2)

    expect((r1.trajectory as Session).sessionId).toBe(case1.sessionId)
    expect((r2.trajectory as Session).sessionId).toBe(case2.sessionId)
  })

  test('test_synth_does_not_clear_shared_exporter_between_cases', async () => {
    // The synthesizer must not clear the shared in-memory exporter between cases — clearing races
    // with concurrent workers and silently drops spans. Per-case isolation is the mapper's job.
    const getFinishedSpans = vi.fn().mockReturnValue([])
    const reset = vi.fn(() => {
      throw new Error('must not clear shared exporter')
    })
    const fakeExporter = { getFinishedSpans, reset }
    const fakeTelemetry = {
      inMemoryExporter: fakeExporter,
      setupInMemoryExporter() {
        return this
      },
      async forceFlush() {},
    }

    const { StrandsEvalsTelemetry } = await import('../telemetry/index.js')
    const spy = vi
      .spyOn(StrandsEvalsTelemetry.prototype, 'setupInMemoryExporter')
      .mockReturnValue(fakeTelemetry as never)
    const inMemorySpy = vi
      .spyOn(StrandsEvalsTelemetry.prototype, 'inMemoryExporter', 'get')
      .mockReturnValue(fakeExporter as never)
    const flushSpy = vi.spyOn(StrandsEvalsTelemetry.prototype, 'forceFlush').mockResolvedValue(undefined)

    try {
      const fakeAgent = { invoke: () => 'ok' }
      const entry: ResolvedEntryPoint = { kind: 'callable_no_arg', obj: () => fakeAgent, spec: 'x:y' }
      const task = synthesizeTaskFunction(entry)

      const evaluationCase = new Case<string, string>({ name: 'c1', input: 'hi' })
      await task(evaluationCase)
      await task(evaluationCase)

      expect(reset).not.toHaveBeenCalled()
      expect(getFinishedSpans).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
      inMemorySpy.mockRestore()
      flushSpy.mockRestore()
    }
  })

  test('test_synth_attaches_session_id_baggage_during_invocation', async () => {
    // The wrapper must set session.id and gen_ai.conversation.id on the active OTel context as W3C
    // Baggage while the agent runs, so the BaggageSpanProcessor can stamp them on every span.
    const captured: Record<string, unknown> = {}

    function factory() {
      return {
        invoke(_prompt: unknown) {
          const ctx = contextApi.active()
          const bag = propagation.getBaggage(ctx)
          captured['session.id'] = bag?.getEntry('session.id')?.value
          captured['gen_ai.conversation.id'] = bag?.getEntry('gen_ai.conversation.id')?.value
          captured.foo = bag?.getEntry('foo')?.value
          return 'ok'
        },
      }
    }

    const entry: ResolvedEntryPoint = { kind: 'callable_no_arg', obj: factory, spec: 'x:y' }
    const task = synthesizeTaskFunction(entry, { foo: 'bar' })

    const evaluationCase = new Case<string, string>({ name: 'c1', input: 'hello' })
    await task(evaluationCase)

    expect(captured['session.id']).toBe(evaluationCase.sessionId)
    expect(captured['gen_ai.conversation.id']).toBe(evaluationCase.sessionId)
    expect(captured.foo).toBe('bar')
  })

  test('test_synth_baggage_detached_after_invocation', async () => {
    // Baggage must be removed from context once the wrapper returns.
    function factory() {
      return { invoke: () => 'ok' }
    }

    const entry: ResolvedEntryPoint = { kind: 'callable_no_arg', obj: factory, spec: 'x:y' }
    const task = synthesizeTaskFunction(entry)

    const evaluationCase = new Case<string, string>({ name: 'c1', input: 'hello' })
    await task(evaluationCase)

    const bag = propagation.getBaggage(contextApi.active())
    expect(bag?.getEntry('session.id')?.value).toBeUndefined()
    expect(bag?.getEntry('gen_ai.conversation.id')?.value).toBeUndefined()
  })

  test('test_synth_one_arg_factory_called_with_case', async () => {
    // callable_one_arg shape must receive the Case so it can read metadata.
    const received: Record<string, unknown> = {}

    function factory(evaluationCase: Case) {
      received.case = evaluationCase
      return {
        invoke(prompt: unknown) {
          return `answered ${String(prompt)} for ${evaluationCase.name}`
        },
      }
    }

    const entry: ResolvedEntryPoint = { kind: 'callable_one_arg', obj: factory, spec: 'x:y' }
    const task = synthesizeTaskFunction(entry)

    const evaluationCase = new Case<string, string>({ name: 'c1', input: 'hi' })
    const result = await task(evaluationCase)

    expect(received.case).toBe(evaluationCase)
    expect(result.output).toBe('answered hi for c1')
  })
})
