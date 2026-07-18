/** Tests for root cause analyzer. */

import { ContextWindowOverflowError } from '@strands-agents/sdk'
import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FailureItem, FailureOutput, RCAOutput } from '../types/detector.js'
import {
  AgentInvocationSpan,
  InferenceSpan,
  Session,
  SpanInfo,
  type Span,
  TextContent,
  ToolCall,
  ToolConfig,
  ToolExecutionSpan,
  ToolResult,
  Trace,
  UserMessage,
} from '../types/trace.js'
import { isContextExceeded } from './utils.js'

// Mock the SDK Agent: record configs and route invoke() through a shared mock,
// mirroring Python's @patch("...root_cause_analyzer.Agent").
const sdkMocks = vi.hoisted(() => ({
  agentConfigs: [] as unknown[],
  invoke: vi.fn(),
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(config: unknown) {
        sdkMocks.agentConfigs.push(config)
      }

      invoke(...args: unknown[]): unknown {
        return sdkMocks.invoke(...args)
      }
    },
  }
})

// Imported after vi.mock so the analyzer sees the mocked Agent.
const { analyzeRootCause, collectDescendants, parseStructuredResult, pruneSessionToFailurePaths, traceToRoots } =
  await import('./root-cause-analyzer.js')

afterEach(() => {
  sdkMocks.agentConfigs.length = 0
  sdkMocks.invoke.mockReset()
})

function spanInfo(spanId = 'span_1', parentSpanId: string | null = null): SpanInfo {
  const now = new Date()
  return new SpanInfo({
    sessionId: 'sess_1',
    spanId,
    traceId: 'trace_1',
    parentSpanId,
    startTime: now,
    endTime: now,
  })
}

function makeSession(spans?: Span[]): Session {
  const resolvedSpans = spans ?? [
    new AgentInvocationSpan({
      spanInfo: spanInfo('span_1'),
      userPrompt: 'Hello',
      agentResponse: 'Hi there',
      availableTools: [new ToolConfig({ name: 'search' })],
    }),
    new InferenceSpan({
      spanInfo: spanInfo('span_2', 'span_1'),
      messages: [new UserMessage({ content: [new TextContent({ text: 'Hello' })] })],
    }),
    new ToolExecutionSpan({
      spanInfo: spanInfo('span_3', 'span_1'),
      toolCall: new ToolCall({ name: 'search', arguments: { q: 'test' } }),
      toolResult: new ToolResult({ content: 'result' }),
    }),
  ]
  return new Session({
    sessionId: 'sess_1',
    traces: [new Trace({ traceId: 'trace_1', sessionId: 'sess_1', spans: resolvedSpans })],
  })
}

function makeFailures(spanIds: string[]): FailureItem[] {
  return spanIds.map(
    (sid) =>
      new FailureItem({ spanId: sid, category: ['hallucination'], confidence: [0.9], evidence: ['test evidence'] }),
  )
}

/** Build the aliased wire-format structured output the SDK Agent returns. */
function makeRcaStructuredOutput(spanIds: string[]): { root_causes: Record<string, unknown>[] } {
  return {
    root_causes: spanIds.map((sid) => ({
      'Failure Span ID': sid,
      Location: sid,
      'Failure Causality': 'PRIMARY_FAILURE',
      'Failure Propagation Impact': ['QUALITY_DEGRADATION'],
      'Failure Detection Timing': 'IMMEDIATELY_AT_OCCURRENCE',
      'Completion Status': 'PARTIAL_SUCCESS',
      'Root Cause Explanation': `Failure at ${sid} due to test issue`,
      'Fix Recommendation': {
        'Fix Type': 'SYSTEM_PROMPT_FIX',
        Recommendation: 'Add instructions to fix the issue',
      },
    })),
  }
}

// --- parseStructuredResult ---

describe('parseStructuredResult', () => {
  it('test_parse_structured_result_basic', () => {
    const output = makeRcaStructuredOutput(['span_1'])
    const result = parseStructuredResult(output)
    expect(result).toHaveLength(1)
    expect(result[0]!.failureSpanId).toBe('span_1')
    expect(result[0]!.location).toBe('span_1')
    expect(result[0]!.causality).toBe('PRIMARY_FAILURE')
    expect(result[0]!.propagationImpact).toEqual(['QUALITY_DEGRADATION'])
    expect(result[0]!.fixType).toBe('SYSTEM_PROMPT_FIX')
    expect(result[0]!.fixRecommendation).toBe('Add instructions to fix the issue')
  })

  it('test_parse_structured_result_multiple', () => {
    const output = makeRcaStructuredOutput(['span_1', 'span_2'])
    const result = parseStructuredResult(output)
    expect(result).toHaveLength(2)
    expect(result[0]!.failureSpanId).toBe('span_1')
    expect(result[1]!.failureSpanId).toBe('span_2')
  })

  it('test_parse_structured_result_empty', () => {
    const result = parseStructuredResult({ root_causes: [] })
    expect(result).toEqual([])
  })
})

// --- traceToRoots ---

describe('traceToRoots', () => {
  it('test_trace_to_roots_single', () => {
    const parentMap = new Map<string, string | null>([['span_1', null]])
    const visited = new Set<string>()
    traceToRoots('span_1', parentMap, visited)
    expect(visited).toEqual(new Set(['span_1']))
  })

  it('test_trace_to_roots_chain', () => {
    const parentMap = new Map<string, string | null>([
      ['span_3', 'span_2'],
      ['span_2', 'span_1'],
      ['span_1', null],
    ])
    const visited = new Set<string>()
    traceToRoots('span_3', parentMap, visited)
    expect(visited).toEqual(new Set(['span_1', 'span_2', 'span_3']))
  })

  it('test_trace_to_roots_already_visited', () => {
    const parentMap = new Map<string, string | null>([
      ['span_2', 'span_1'],
      ['span_1', null],
    ])
    const visited = new Set<string>(['span_1'])
    traceToRoots('span_2', parentMap, visited)
    expect(visited).toEqual(new Set(['span_1', 'span_2']))
  })
})

// --- collectDescendants ---

describe('collectDescendants', () => {
  it('test_collect_descendants_basic', () => {
    const childrenMap = new Map<string, string[]>([
      ['span_1', ['span_2', 'span_3']],
      ['span_2', ['span_4']],
    ])
    const visited = new Set<string>()
    collectDescendants('span_1', childrenMap, visited, 10)
    expect(visited).toEqual(new Set(['span_2', 'span_3', 'span_4']))
  })

  it('test_collect_descendants_limit', () => {
    const childrenMap = new Map<string, string[]>([['span_1', ['span_2', 'span_3', 'span_4', 'span_5']]])
    const visited = new Set<string>()
    collectDescendants('span_1', childrenMap, visited, 2)
    expect(visited.size).toBe(2)
  })

  it('test_collect_descendants_zero', () => {
    const childrenMap = new Map<string, string[]>([['span_1', ['span_2']]])
    const visited = new Set<string>()
    collectDescendants('span_1', childrenMap, visited, 0)
    expect(visited).toEqual(new Set())
  })

  it('test_collect_descendants_no_children', () => {
    const childrenMap = new Map<string, string[]>()
    const visited = new Set<string>()
    collectDescendants('span_1', childrenMap, visited, 10)
    expect(visited).toEqual(new Set())
  })
})

// --- pruneSessionToFailurePaths ---

describe('pruneSessionToFailurePaths', () => {
  it('test_prune_keeps_failure_and_ancestors', () => {
    const spans = [
      new AgentInvocationSpan({
        spanInfo: spanInfo('root'),
        userPrompt: 'hello',
        agentResponse: 'hi',
        availableTools: [],
      }),
      new InferenceSpan({
        spanInfo: spanInfo('mid', 'root'),
        messages: [new UserMessage({ content: [new TextContent({ text: 'x' })] })],
      }),
      new ToolExecutionSpan({
        spanInfo: spanInfo('failure', 'mid'),
        toolCall: new ToolCall({ name: 't', arguments: {} }),
        toolResult: new ToolResult({ content: 'err' }),
      }),
      new InferenceSpan({
        spanInfo: spanInfo('unrelated', 'root'),
        messages: [new UserMessage({ content: [new TextContent({ text: 'y' })] })],
      }),
    ]
    const session = makeSession(spans)
    const pruned = pruneSessionToFailurePaths(session, ['failure'])

    const keptIds = new Set(pruned.traces[0]!.spans.map((s) => s.spanInfo.spanId))
    expect(keptIds.has('root')).toBe(true)
    expect(keptIds.has('mid')).toBe(true)
    expect(keptIds.has('failure')).toBe(true)
    expect(keptIds.has('unrelated')).toBe(false)
  })

  it('test_prune_empty_failures', () => {
    const session = makeSession()
    const pruned = pruneSessionToFailurePaths(session, [])
    expect(pruned.traces[0]!.spans).toHaveLength(session.traces[0]!.spans.length)
  })

  it('test_prune_nonexistent_failure_span', () => {
    const session = makeSession()
    const pruned = pruneSessionToFailurePaths(session, ['nonexistent'])
    expect(pruned.traces[0]!.spans).toHaveLength(0)
  })

  it('test_prune_does_not_mutate_original', () => {
    const session = makeSession()
    const originalCount = session.traces[0]!.spans.length
    pruneSessionToFailurePaths(session, ['nonexistent'])
    expect(session.traces[0]!.spans).toHaveLength(originalCount)
  })

  it('test_prune_keeps_descendants', () => {
    const spans = [
      new AgentInvocationSpan({
        spanInfo: spanInfo('root'),
        userPrompt: 'hello',
        agentResponse: 'hi',
        availableTools: [],
      }),
      new InferenceSpan({
        spanInfo: spanInfo('failure', 'root'),
        messages: [new UserMessage({ content: [new TextContent({ text: 'x' })] })],
      }),
      new ToolExecutionSpan({
        spanInfo: spanInfo('child1', 'failure'),
        toolCall: new ToolCall({ name: 't', arguments: {} }),
        toolResult: new ToolResult({ content: 'ok' }),
      }),
      new ToolExecutionSpan({
        spanInfo: spanInfo('child2', 'failure'),
        toolCall: new ToolCall({ name: 't', arguments: {} }),
        toolResult: new ToolResult({ content: 'ok' }),
      }),
    ]
    const session = makeSession(spans)
    const pruned = pruneSessionToFailurePaths(session, ['failure'], 10)

    const keptIds = new Set(pruned.traces[0]!.spans.map((s) => s.spanInfo.spanId))
    expect(keptIds.has('child1')).toBe(true)
    expect(keptIds.has('child2')).toBe(true)
  })
})

// --- isContextExceeded ---

describe('isContextExceeded (root cause analyzer)', () => {
  it('test_is_context_exceeded_strands_exception', () => {
    expect(isContextExceeded(new ContextWindowOverflowError('too big'))).toBe(true)
  })

  it('test_is_context_exceeded_string_match', () => {
    expect(isContextExceeded(new Error('The context window is exceeded'))).toBe(true)
    expect(isContextExceeded(new Error('Input too long for model'))).toBe(true)
    expect(isContextExceeded(new Error('max_tokens limit reached'))).toBe(true)
  })

  it('test_is_context_exceeded_unrelated', () => {
    expect(isContextExceeded(new Error('Something else'))).toBe(false)
  })
})

// --- analyzeRootCause (with mocked Agent) ---

describe('analyzeRootCause', () => {
  it('test_analyze_root_cause_empty_failures', async () => {
    const session = makeSession()
    const output = await analyzeRootCause(session, { failures: [] })
    expect(output).toBeInstanceOf(RCAOutput)
    expect(output.rootCauses).toEqual([])
  })

  it('test_analyze_root_cause_direct', async () => {
    sdkMocks.invoke.mockResolvedValue({ structuredOutput: makeRcaStructuredOutput(['span_2']) })

    const session = makeSession()
    const failures = makeFailures(['span_2'])
    const output = await analyzeRootCause(session, { failures })

    expect(output).toBeInstanceOf(RCAOutput)
    expect(output.rootCauses).toHaveLength(1)
    expect(output.rootCauses[0]!.failureSpanId).toBe('span_2')
    expect(output.rootCauses[0]!.causality).toBe('PRIMARY_FAILURE')
  })

  it('test_analyze_root_cause_passes_model', async () => {
    sdkMocks.invoke.mockResolvedValue({ structuredOutput: makeRcaStructuredOutput(['span_2']) })

    const session = makeSession()
    const failures = makeFailures(['span_2'])
    await analyzeRootCause(session, { failures, model: 'us.anthropic.claude-sonnet-4-20250514-v1:0' })

    expect(sdkMocks.agentConfigs).toHaveLength(1)
    const config = sdkMocks.agentConfigs[0] as { model?: unknown }
    // A model-id string is wrapped into a BedrockModel and passed to Agent.
    expect(config.model).toBeDefined()
  })

  it('test_analyze_root_cause_context_overflow_falls_to_pruning', async () => {
    sdkMocks.invoke
      .mockRejectedValueOnce(new ContextWindowOverflowError('too big'))
      .mockResolvedValueOnce({ structuredOutput: makeRcaStructuredOutput(['span_2']) })

    const session = makeSession()
    const failures = makeFailures(['span_2'])
    const output = await analyzeRootCause(session, { failures })

    expect(output).toBeInstanceOf(RCAOutput)
    expect(output.rootCauses).toHaveLength(1)
  })

  it('test_analyze_root_cause_non_context_error_raises', async () => {
    sdkMocks.invoke.mockRejectedValue(new Error('Something else broke'))

    const session = makeSession()
    const failures = makeFailures(['span_2'])
    await expect(analyzeRootCause(session, { failures })).rejects.toThrow(/Something else broke/)
  })

  it('test_analyze_root_cause_auto_detects_failures', async () => {
    // When failures is null/undefined, detectFailures is called automatically.
    const detector = await import('./failure-detector.js')
    const detectSpy = vi
      .spyOn(detector, 'detectFailures')
      .mockResolvedValue(new FailureOutput({ sessionId: 'sess_1', failures: makeFailures(['span_2']) }))
    sdkMocks.invoke.mockResolvedValue({ structuredOutput: makeRcaStructuredOutput(['span_2']) })

    const session = makeSession()
    const output = await analyzeRootCause(session, { failures: null })

    expect(detectSpy).toHaveBeenCalledOnce()
    expect(output.rootCauses).toHaveLength(1)
    detectSpy.mockRestore()
  })

  it('test_analyze_root_cause_auto_detect_no_failures', async () => {
    const detector = await import('./failure-detector.js')
    const detectSpy = vi
      .spyOn(detector, 'detectFailures')
      .mockResolvedValue(new FailureOutput({ sessionId: 'sess_1', failures: [] }))

    const session = makeSession()
    const output = await analyzeRootCause(session, { failures: null })

    expect(output).toBeInstanceOf(RCAOutput)
    expect(output.rootCauses).toEqual([])
    detectSpy.mockRestore()
  })

  it('test_analyze_root_cause_multiple_root_causes', () => {
    const output = makeRcaStructuredOutput(['span_1', 'span_2', 'span_3'])
    const result = parseStructuredResult(output)
    expect(result).toHaveLength(3)
    ;['span_1', 'span_2', 'span_3'].forEach((sid, i) => {
      expect(result[i]!.failureSpanId).toBe(sid)
      expect(result[i]!.rootCauseExplanation).toBe(`Failure at ${sid} due to test issue`)
    })
  })
})
