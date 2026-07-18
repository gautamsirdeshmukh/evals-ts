import { describe, expect, it } from 'vitest'
import type { EvaluationData } from '../../types/evaluation.js'
import { Session, SpanInfo, ToolCall, ToolExecutionSpan, ToolResult, Trace } from '../../types/trace.js'
import { ToolCalled } from './trajectory.js'

function makeSpanInfo(sessionId = 's1'): SpanInfo {
  const now = new Date()
  return new SpanInfo({ traceId: 't1', spanId: 'sp1', sessionId, startTime: now, endTime: now })
}

function makeToolSpan(toolName: string, sessionId = 's1'): ToolExecutionSpan {
  return new ToolExecutionSpan({
    spanInfo: makeSpanInfo(sessionId),
    toolCall: new ToolCall({ name: toolName, arguments: {} }),
    toolResult: new ToolResult({ content: 'result' }),
  })
}

function makeSession(toolNames: string[], sessionId = 's1'): Session {
  const spans = toolNames.map((name) => makeToolSpan(name, sessionId))
  return new Session({
    sessionId,
    traces: [new Trace({ traceId: 't1', sessionId, spans })],
  })
}

describe('ToolCalled', () => {
  it('tool_found_in_list_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: ['search', 'calculator', 'format'] }
    const results = evaluator.evaluate(data)
    expect(results).toHaveLength(1)
    expect(results[0]!.score).toBe(1.0)
    expect(results[0]!.testPass).toBe(true)
  })

  it('tool_not_found_in_list_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: ['search', 'format'] }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
  })

  it('tool_found_in_session_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const session = makeSession(['search', 'calculator'])
    const data: EvaluationData = { input: 'q', actualTrajectory: session }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('tool_not_found_in_session_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const session = makeSession(['search', 'format'])
    const data: EvaluationData = { input: 'q', actualTrajectory: session }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(false)
  })

  it('none_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: null }
    const results = evaluator.evaluate(data)
    expect(results[0]!.score).toBe(0.0)
    expect(results[0]!.testPass).toBe(false)
    expect(results[0]!.reason).toContain('no trajectory')
  })

  it('empty_list_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: [] }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(false)
  })

  it('empty_session_trajectory', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const session = new Session({ sessionId: 's1', traces: [] })
    const data: EvaluationData = { input: 'q', actualTrajectory: session }
    const results = evaluator.evaluate(data)
    expect(results[0]!.testPass).toBe(false)
  })

  it('reason_on_found', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: ['calculator'] }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('was called')
  })

  it('reason_on_not_found', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: ['search'] }
    const results = evaluator.evaluate(data)
    expect(results[0]!.reason).toContain('was not called')
  })

  it('evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const data: EvaluationData = { input: 'q', actualTrajectory: ['calculator'] }
    const results = await evaluator.evaluateAsync(data)
    expect(results[0]!.testPass).toBe(true)
  })

  it('to_dict', () => {
    const evaluator = new ToolCalled({ toolName: 'calculator' })
    const d = evaluator.toJSON()
    expect(d.evaluator_type).toBe('ToolCalled')
    expect(d.tool_name).toBe('calculator')
  })
})
