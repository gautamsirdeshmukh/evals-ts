/** Tests for chunking utilities. */

import { describe, expect, it } from 'vitest'
import { FailureItem } from '../types/detector.js'
import {
  InferenceSpan,
  SpanInfo,
  TextContent,
  ToolCall,
  ToolExecutionSpan,
  ToolResult,
  UserMessage,
} from '../types/trace.js'
import { CHARS_PER_TOKEN, DEFAULT_MAX_INPUT_TOKENS } from './constants.js'
import {
  computeOverlap,
  estimateTokens,
  mergeChunkFailures,
  splitSpansByTokens,
  wouldExceedContext,
} from './chunking.js'

function makeSpanInfo(spanId: string, traceId = 'trace_1'): SpanInfo {
  const now = new Date()
  return new SpanInfo({
    sessionId: 'sess_1',
    spanId,
    traceId,
    startTime: now,
    endTime: now,
  })
}

/** Create a ToolExecutionSpan with controllable content size. */
function makeToolSpan(spanId: string, contentSize = 100, traceId = 'trace_1'): ToolExecutionSpan {
  return new ToolExecutionSpan({
    spanInfo: makeSpanInfo(spanId, traceId),
    toolCall: new ToolCall({ name: 'test_tool', arguments: { data: 'x'.repeat(contentSize) } }),
    toolResult: new ToolResult({ content: 'y'.repeat(contentSize) }),
  })
}

// Included for parity with the Python test helper; not directly exercised.
function makeInferenceSpan(spanId: string): InferenceSpan {
  return new InferenceSpan({
    spanInfo: makeSpanInfo(spanId),
    messages: [new UserMessage({ content: [new TextContent({ text: 'Hello' })] })],
  })
}
void makeInferenceSpan

// NOTE: Python branches its token-estimate assertions on whether tiktoken is
// available. Node has no equivalent bundled encoder, so estimateTokens is always
// the deterministic character-based estimate; these tests assert that branch.

describe('estimateTokens', () => {
  it('test_estimate_tokens_empty', () => {
    expect(estimateTokens('')).toBe(0)
  })

  it('test_estimate_tokens_short', () => {
    const text = 'Hello world'
    expect(estimateTokens(text)).toBe(Math.floor(text.length / CHARS_PER_TOKEN))
  })

  it('test_estimate_tokens_long', () => {
    const text = 'a'.repeat(1000)
    expect(estimateTokens(text)).toBe(333) // 1000 // 3
  })

  it('test_estimate_tokens_returns_positive_for_nonempty', () => {
    expect(estimateTokens('x')).toBeGreaterThan(0)
    expect(estimateTokens('Hello world, this is a test.')).toBeGreaterThan(0)
  })
})

describe('wouldExceedContext', () => {
  it('test_would_exceed_context_small', () => {
    expect(wouldExceedContext('Hello world')).toBe(false)
  })

  it('test_would_exceed_context_large', () => {
    const bigText = 'x'.repeat(600_000)
    expect(wouldExceedContext(bigText)).toBe(true)
  })

  it('test_would_exceed_context_custom_limit', () => {
    expect(wouldExceedContext('x'.repeat(1000), 30)).toBe(true)
  })

  it('test_would_exceed_context_just_under', () => {
    expect(wouldExceedContext('Hello world', 100_000)).toBe(false)
  })

  it('test_would_exceed_context_uses_preflight_margin', () => {
    expect(wouldExceedContext('short text', 200_000)).toBe(false)
  })
})

describe('computeOverlap', () => {
  it('test_compute_overlap_constraint_1_span_count', () => {
    const spans = Array.from({ length: 10 }, (_, i) => makeToolSpan(`s${i}`, 100))
    const counts = Array.from({ length: 10 }, () => 50)
    const result = computeOverlap(spans, counts, 50, 10000, 3, 0.5)
    expect(result.spans).toHaveLength(3)
    expect(result.tokenCounts).toHaveLength(3)
  })

  it('test_compute_overlap_constraint_2_ratio', () => {
    const spans = Array.from({ length: 5 }, (_, i) => makeToolSpan(`s${i}`, 5000))
    const counts = Array.from({ length: 5 }, () => 2000)
    // max overlap = 5000 * 0.5 = 2500; 5 * 2000 = 10000 > 2500, trim until 1 span
    const result = computeOverlap(spans, counts, 100, 5000, 5, 0.5)
    expect(result.spans).toHaveLength(1)
  })

  it('test_compute_overlap_constraint_3_hard_budget', () => {
    const spans = Array.from({ length: 3 }, (_, i) => makeToolSpan(`s${i}`, 100))
    const counts = [4000, 4000, 4000]
    // Constraint 2 (ratio=0.1, max_overlap=4500): trims 3->1 span (4000 <= 4500)
    // Constraint 3: 4000 + 4000 = 8000 > 5000 -> trims to 0
    const result = computeOverlap(spans, counts, 4000, 5000, 3, 0.1)
    expect(result.spans).toHaveLength(0)
  })

  it('test_compute_overlap_empty_prev', () => {
    const result = computeOverlap([], [], 100, 10000, 5, 0.5)
    expect(result.spans).toEqual([])
    expect(result.tokenCounts).toEqual([])
  })

  it('test_compute_overlap_zero_overlap_requested', () => {
    const spans = Array.from({ length: 5 }, (_, i) => makeToolSpan(`s${i}`, 100))
    const counts = Array.from({ length: 5 }, () => 50)
    const result = computeOverlap(spans, counts, 50, 10000, 0, 0.5)
    expect(result.spans).toEqual([])
  })
})

describe('splitSpansByTokens', () => {
  it('test_split_spans_single_chunk', () => {
    const spans = Array.from({ length: 3 }, (_, i) => makeToolSpan(`span_${i}`, 10))
    const chunks = splitSpansByTokens(spans, { maxTokens: DEFAULT_MAX_INPUT_TOKENS })
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toHaveLength(3)
  })

  it('test_split_spans_multiple_chunks', () => {
    const spans = Array.from({ length: 10 }, (_, i) => makeToolSpan(`span_${i}`, 2000))
    const chunks = splitSpansByTokens(spans, { maxTokens: 5000, overlapSpans: 1 })
    expect(chunks.length).toBeGreaterThan(1)
    const allSpanIds = new Set<string>()
    for (const chunk of chunks) {
      for (const span of chunk) {
        allSpanIds.add(span.spanInfo.spanId!)
      }
    }
    expect(allSpanIds.size).toBe(10)
  })

  it('test_split_spans_overlap', () => {
    const spans = Array.from({ length: 10 }, (_, i) => makeToolSpan(`span_${i}`, 2000))
    const chunks = splitSpansByTokens(spans, { maxTokens: 7000, overlapSpans: 2 })
    if (chunks.length > 1) {
      const lastOfFirst = chunks[0]!.at(-1)!.spanInfo.spanId
      const firstIdsOfSecond = chunks[1]!.map((s) => s.spanInfo.spanId)
      expect(firstIdsOfSecond).toContain(lastOfFirst)
    }
  })

  it('test_split_spans_full_overlap_with_headroom', () => {
    const spans = Array.from({ length: 20 }, (_, i) => makeToolSpan(`span_${i}`, 100))
    const chunks = splitSpansByTokens(spans, { maxTokens: 4200, overlapSpans: 2 })
    if (chunks.length > 1) {
      const lastOfFirst = chunks[0]!.slice(-2).map((s) => s.spanInfo.spanId)
      const firstOfSecond = chunks[1]!.slice(0, 2).map((s) => s.spanInfo.spanId)
      expect(lastOfFirst).toEqual(firstOfSecond)
    }
  })

  it('test_split_spans_no_overlap', () => {
    const spans = Array.from({ length: 10 }, (_, i) => makeToolSpan(`span_${i}`, 2000))
    const chunks = splitSpansByTokens(spans, { maxTokens: 5000, overlapSpans: 0 })
    if (chunks.length > 1) {
      const firstIds = new Set(chunks[0]!.map((s) => s.spanInfo.spanId))
      const secondIds = chunks[1]!.map((s) => s.spanInfo.spanId)
      expect(secondIds.some((id) => firstIds.has(id))).toBe(false)
    }
  })

  it('test_split_spans_empty', () => {
    expect(splitSpansByTokens([], { maxTokens: 1000 })).toEqual([])
  })

  it('test_split_spans_with_prompt_overhead', () => {
    const spans = Array.from({ length: 10 }, (_, i) => makeToolSpan(`span_${i}`, 2000))
    const chunksNoOverhead = splitSpansByTokens(spans, { maxTokens: 5000, overlapSpans: 0 })
    const chunksWithOverhead = splitSpansByTokens(spans, {
      maxTokens: 5000,
      overlapSpans: 0,
      promptOverheadTokens: 1000,
    })
    expect(chunksWithOverhead.length).toBeGreaterThanOrEqual(chunksNoOverhead.length)
  })

  it('test_split_spans_oversized_span_isolated', () => {
    const small = Array.from({ length: 3 }, (_, i) => makeToolSpan(`small_${i}`, 100))
    const huge = makeToolSpan('huge_span', 500_000)
    const spans = [...small, huge, makeToolSpan('after', 100)]

    const chunks = splitSpansByTokens(spans, { maxTokens: 5000, overlapSpans: 2 })
    const hugeChunks = chunks.filter((c) => c.some((s) => s.spanInfo.spanId === 'huge_span'))
    expect(hugeChunks).toHaveLength(1)
    expect(hugeChunks[0]).toHaveLength(1) // isolated, nothing else
  })

  it('test_split_spans_uses_chunk_margin', () => {
    const spans = Array.from({ length: 20 }, (_, i) => makeToolSpan(`span_${i}`, 2000))
    const chunks = splitSpansByTokens(spans, { maxTokens: 10000, overlapSpans: 0 })
    expect(chunks.length).toBeGreaterThan(1)
  })
})

describe('mergeChunkFailures', () => {
  it('test_merge_no_overlap', () => {
    const chunk1 = [new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.9], evidence: ['ev_a'] })]
    const chunk2 = [new FailureItem({ spanId: 'span_2', category: ['error_b'], confidence: [0.9], evidence: ['ev_b'] })]
    const merged = mergeChunkFailures([chunk1, chunk2])
    expect(merged).toHaveLength(2)
  })

  it('test_merge_same_span_different_category', () => {
    const chunk1 = [new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.9], evidence: ['ev_a'] })]
    const chunk2 = [new FailureItem({ spanId: 'span_1', category: ['error_b'], confidence: [0.9], evidence: ['ev_b'] })]
    const merged = mergeChunkFailures([chunk1, chunk2])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.category).toHaveLength(2)
    expect(merged[0]!.category).toContain('error_a')
    expect(merged[0]!.category).toContain('error_b')
  })

  it('test_merge_same_span_same_category_keeps_highest', () => {
    const chunk1 = [new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.5], evidence: ['weak'] })]
    const chunk2 = [
      new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.9], evidence: ['strong'] }),
    ]
    const merged = mergeChunkFailures([chunk1, chunk2])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.confidence[0]).toBe(0.9)
    expect(merged[0]!.evidence[0]).toBe('strong')
  })

  it('test_merge_same_span_same_category_no_downgrade', () => {
    const chunk1 = [
      new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.9], evidence: ['strong'] }),
    ]
    const chunk2 = [new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.5], evidence: ['weak'] })]
    const merged = mergeChunkFailures([chunk1, chunk2])
    expect(merged[0]!.confidence[0]).toBe(0.9)
    expect(merged[0]!.evidence[0]).toBe('strong')
  })

  it('test_merge_empty', () => {
    expect(mergeChunkFailures([])).toEqual([])
    expect(mergeChunkFailures([[]])).toEqual([])
  })

  it('test_merge_does_not_mutate_originals', () => {
    const item = new FailureItem({ spanId: 'span_1', category: ['error_a'], confidence: [0.9], evidence: ['ev_a'] })
    const chunk1 = [item]
    const chunk2 = [new FailureItem({ spanId: 'span_1', category: ['error_b'], confidence: [0.9], evidence: ['ev_b'] })]
    mergeChunkFailures([chunk1, chunk2])
    // Original item should be unchanged
    expect(item.category).toHaveLength(1)
    expect(item.category[0]).toBe('error_a')
  })
})
