import { AfterToolCallEvent, BeforeToolCallEvent } from '@strands-agents/sdk'
import { expect, test } from 'vitest'
import { Session } from '../../types/trace.js'
import { buildComparisonSession, captureToolCalls, summarizeToolTiming, type CapturedToolCall } from './trace.js'

test('calculates union time, overlap, and peak concurrency from tool intervals', () => {
  const calls = [call('one', 0, 30), call('two', 10, 40), call('three', 50, 60)]

  expect(summarizeToolTiming(calls)).toEqual({
    tracedCallCount: 3,
    wallClockMs: 50,
    overlapMs: 20,
    maxConcurrency: 2,
  })
})

test('ignores incomplete intervals rather than fabricating concurrency', () => {
  const incomplete = { ...call('one', 0, 30), endTime: null, durationMs: null }

  expect(summarizeToolTiming([incomplete])).toEqual({
    tracedCallCount: 0,
    wallClockMs: 0,
    overlapMs: 0,
    maxConcurrency: 0,
  })
})

test('builds one Evals trace per conversation turn', () => {
  const session = buildComparisonSession(
    'session',
    [
      { turn: 0, prompt: 'first', response: 'noted', startTime: 1, endTime: 2, traces: [] },
      { turn: 1, prompt: 'second', response: 'done', startTime: 3, endTime: 6, traces: [] },
    ],
    [{ ...call('lookup', 4, 5), turn: 1 }],
    {},
  )

  expect(session).toBeInstanceOf(Session)
  expect(session.traces).toHaveLength(2)
  expect(session.traces[0]!.spans).toHaveLength(1)
  expect(session.traces[1]!.spans).toHaveLength(2)
})

test('captures concurrent calls by tool-use ID with SDK hooks', () => {
  const callbacks = new Map<unknown, (event: any) => void>()
  const agent = {
    addHook(type: unknown, callback: (event: any) => void) {
      callbacks.set(type, callback)
      return () => callbacks.delete(type)
    },
  }
  const capture = captureToolCalls(agent)
  capture.setTurn(2)
  callbacks.get(BeforeToolCallEvent)!({
    toolUse: { name: 'weather', toolUseId: 'call-1', input: { city: 'Seattle' } },
  })
  callbacks.get(BeforeToolCallEvent)!({
    toolUse: { name: 'flights', toolUseId: 'call-2', input: { city: 'Seattle' } },
  })
  callbacks.get(AfterToolCallEvent)!({
    toolUse: { name: 'weather', toolUseId: 'call-1', input: { city: 'Seattle' } },
    result: {
      status: 'success',
      content: [{ type: 'textBlock', text: 'sunny' }],
    },
  })
  callbacks.get(AfterToolCallEvent)!({
    toolUse: { name: 'flights', toolUseId: 'call-2', input: { city: 'Seattle' } },
    result: {
      status: 'error',
      content: [{ type: 'textBlock', text: 'unavailable' }],
      error: new Error('unavailable'),
    },
    error: new Error('unavailable'),
  })
  capture.dispose()

  expect(capture.calls).toHaveLength(2)
  expect(capture.calls[0]).toMatchObject({
    toolName: 'weather',
    toolUseId: 'call-1',
    output: 'sunny',
    success: true,
    turn: 2,
    source: 'hook',
  })
  expect(capture.calls[1]).toMatchObject({
    toolName: 'flights',
    error: 'unavailable',
    success: false,
  })
  expect(callbacks.size).toBe(0)
})

function call(toolName: string, startTime: number, endTime: number): CapturedToolCall {
  return {
    toolName,
    toolUseId: `${toolName}-id`,
    input: {},
    output: 'ok',
    error: null,
    success: true,
    startTime,
    endTime,
    durationMs: endTime - startTime,
    turn: 0,
    source: 'trace',
  }
}
