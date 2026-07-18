/** Tests for TraceProvider ABC and exception hierarchy. */

import { describe, expect, it } from 'vitest'
import { ProviderError, SessionNotFoundError, TraceProviderError } from './exceptions.js'
import { TraceProvider } from './trace-provider.js'
import type { TaskOutput } from '../types/evaluation.js'
import { Session } from '../types/trace.js'

/** Minimal concrete implementation for testing the ABC. */
class ConcreteProvider extends TraceProvider {
  constructor(private readonly session: Session | null = null) {
    super()
  }

  override async getEvaluationData(sessionId: string): Promise<TaskOutput> {
    if (this.session === null) {
      throw new SessionNotFoundError(`No session found: ${sessionId}`)
    }
    return {
      output: 'test response',
      trajectory: this.session,
    }
  }
}

describe('ExceptionHierarchy', () => {
  it('trace_provider_error_is_exception', () => {
    expect(new TraceProviderError('x')).toBeInstanceOf(Error)
  })

  it('session_not_found_is_trace_provider_error', () => {
    expect(new SessionNotFoundError('x')).toBeInstanceOf(TraceProviderError)
  })

  it('provider_error_is_trace_provider_error', () => {
    expect(new ProviderError('x')).toBeInstanceOf(TraceProviderError)
  })

  it('exceptions_carry_message', () => {
    const err = new SessionNotFoundError('session-123 not found')
    expect(String(err)).toContain('session-123 not found')
  })

  it('catching_base_catches_all', () => {
    for (const ExcClass of [SessionNotFoundError, ProviderError]) {
      expect(() => {
        throw new ExcClass('test')
      }).toThrow(TraceProviderError)
    }
  })
})

describe('TraceProviderABC', () => {
  it('cannot_instantiate_without_get_evaluation_data', () => {
    // TS `abstract` is erased at runtime, so instantiation itself succeeds, but the
    // abstract getEvaluationData is unimplemented — invoking it is not callable.
    const bare = new (TraceProvider as any)()
    expect(bare.getEvaluationData).toBeUndefined()
  })

  it('concrete_provider_instantiates', () => {
    const provider = new ConcreteProvider()
    expect(provider).toBeInstanceOf(TraceProvider)
  })

  it('get_evaluation_data_returns_task_output', async () => {
    const session = new Session({ sessionId: 's1', traces: [] })
    const provider = new ConcreteProvider(session)
    const result = await provider.getEvaluationData('s1')
    expect(result.output).toBe('test response')
    expect(result.trajectory).toBe(session)
  })

  it('get_evaluation_data_raises_session_not_found', async () => {
    const provider = new ConcreteProvider(null)
    await expect(provider.getEvaluationData('missing')).rejects.toThrow(/No session found/)
  })

  it('as_task_returns_callable', () => {
    const session = new Session({ sessionId: 's1', traces: [] })
    const provider = new ConcreteProvider(session)
    const task = provider.asTask()
    expect(typeof task).toBe('function')
  })

  it('as_task_callable_delegates_to_get_evaluation_data', async () => {
    const session = new Session({ sessionId: 's1', traces: [] })
    const provider = new ConcreteProvider(session)
    const task = provider.asTask()

    const result = await task({ sessionId: 's1' } as any)
    expect(result.output).toBe('test response')
    expect(result.trajectory).toBe(session)
  })
})
