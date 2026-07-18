/** Tests for OpenSearchProvider. */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OpenSearchProvider, type OpenSearchRetriever } from './opensearch-provider.js'
import { makeAgentSpan, makeToolSpan } from '../mappers/opensearch-helpers.js'
import type { Session } from '../types/trace.js'

// Mock the genai-sdk types
function mockSessionRecord(traces: any[] = []): { traces: any[] } {
  return { traces }
}

function mockTraceRecord(traceId = 'trace-1', spans: any[] = []): { trace_id: string; spans: any[] } {
  return { trace_id: traceId, spans }
}

let mockRetriever: { getTraces: ReturnType<typeof vi.fn> }
let provider: OpenSearchProvider

beforeEach(() => {
  mockRetriever = { getTraces: vi.fn() }
  provider = new OpenSearchProvider({ retriever: mockRetriever as OpenSearchRetriever })
})

describe('GetEvaluationData', () => {
  it('happy_path', async () => {
    const spans = [
      makeAgentSpan({ userPrompt: 'Hello', agentResponse: 'Hi there' }),
      makeToolSpan({ toolName: 'greet' }),
    ]
    mockRetriever.getTraces.mockResolvedValue(mockSessionRecord([mockTraceRecord('trace-1', spans)]))

    const result = await provider.getEvaluationData('sess-1')

    expect(result.output).toBe('Hi there')
    expect(result.trajectory).not.toBeNull()
    expect((result.trajectory as Session).traces).toHaveLength(1)
  })

  it('no_traces_raises_session_not_found', async () => {
    mockRetriever.getTraces.mockResolvedValue(mockSessionRecord([]))

    await expect(provider.getEvaluationData('nonexistent')).rejects.toThrow(/No traces found/)
  })

  it('retriever_error_raises_provider_error', async () => {
    mockRetriever.getTraces.mockRejectedValue(new Error('connection refused'))

    await expect(provider.getEvaluationData('sess-1')).rejects.toThrow(/Failed to query OpenSearch/)
  })
})

describe('MultipleTraces', () => {
  it('spans_from_multiple_traces_are_regrouped', async () => {
    mockRetriever.getTraces.mockResolvedValue(
      mockSessionRecord([
        mockTraceRecord('t1', [makeAgentSpan({ traceId: 't1', spanId: 'a1', userPrompt: 'Q1', agentResponse: 'A1' })]),
        mockTraceRecord('t2', [makeAgentSpan({ traceId: 't2', spanId: 'a2', userPrompt: 'Q2', agentResponse: 'A2' })]),
      ]),
    )

    const result = await provider.getEvaluationData('sess-1')
    const session = result.trajectory as Session
    expect(session.traces).toHaveLength(2)
    const traceIds = new Set(session.traces.map((t) => t.traceId))
    expect(traceIds).toEqual(new Set(['t1', 't2']))
  })
})

describe('ExtractOutput', () => {
  it('extracts_last_agent_response', async () => {
    const spans = [
      makeAgentSpan({ spanId: 'a1', agentResponse: 'First', startTime: '2026-01-01T00:00:00Z' }),
      makeAgentSpan({ spanId: 'a2', agentResponse: 'Final answer', startTime: '2026-01-01T00:00:01Z' }),
    ]
    mockRetriever.getTraces.mockResolvedValue(mockSessionRecord([mockTraceRecord('trace-1', spans)]))

    const result = await provider.getEvaluationData('sess-1')
    expect(result.output).toBe('Final answer')
  })

  it('empty_output_when_no_agent_spans', async () => {
    const spans = [makeToolSpan()]
    mockRetriever.getTraces.mockResolvedValue(mockSessionRecord([mockTraceRecord('trace-1', spans)]))

    const result = await provider.getEvaluationData('sess-1')
    expect(result.output).toBe('')
  })
})

describe('ImportError', () => {
  it('missing_retriever_raises_error', () => {
    // Python raises ImportError when the opensearch SDK is missing. In TS the
    // retriever is injected, so a missing retriever raises at construction time.
    expect(() => new OpenSearchProvider({ host: 'https://localhost:9200' })).toThrow(/retriever is required/)
  })
})
