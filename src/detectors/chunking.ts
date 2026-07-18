/**
 * Shared utilities for context window management and span chunking.
 *
 * Used by detectFailures, summarizeExecution, and analyzeRootCause
 * to handle sessions that exceed LLM context limits.
 *
 * Uses a character-based token estimate. (The Python implementation uses
 * tiktoken via the strands SDK when available, with a character-based
 * fallback; Node has no equivalent bundled encoder, so we always use the
 * character-based estimate.)
 */

import { type FailureItem, FailureItem as FailureItemClass } from '../types/detector.js'
import { type Span, spanToJSON } from '../types/trace.js'
import {
  CHARS_PER_TOKEN,
  CHUNK_MIN_NEW_CONTENT_RATIO,
  CHUNK_OVERLAP_SPANS,
  CHUNK_SAFETY_MARGIN,
  DEFAULT_MAX_INPUT_TOKENS,
  PREFLIGHT_SAFETY_MARGIN,
} from './constants.js'

/**
 * Estimate token count for a text string.
 *
 * Any non-empty input returns at least 1 so that short JSON punctuation
 * (``"{"``, ``","``) contributes to the cumulative count during chunking
 * rather than rounding to zero.
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0
  }
  return Math.max(1, Math.floor(text.length / CHARS_PER_TOKEN))
}

/**
 * Pre-flight check: would this prompt likely exceed context?
 *
 * Uses a generous safety margin so that more sessions attempt
 * direct analysis, which is always higher quality than chunked.
 * If the estimate is wrong (false negative), the model returns a
 * context-exceeded error, which triggers the chunking fallback.
 */
export function wouldExceedContext(promptText: string, maxInputTokens = DEFAULT_MAX_INPUT_TOKENS): boolean {
  return estimateTokens(promptText) > Math.floor(maxInputTokens * PREFLIGHT_SAFETY_MARGIN)
}

/**
 * Compute overlap spans for the next chunk, applying all constraints.
 *
 * Constraints applied in order:
 * 1. numberOfOverlapSpans: maximum number of spans to consider
 * 2. minimumNewContentRatio: limits overlap to (1 - ratio) of available tokens
 * 3. Token limit: overlap + next_span must fit within availableTokenLimit
 */
export function computeOverlap(
  previousSpans: Span[],
  previousTokenCounts: number[],
  nextSpanTokenCount: number,
  availableTokenLimit: number,
  numberOfOverlapSpans: number,
  minimumNewContentRatio: number,
): { spans: Span[]; tokenCounts: number[] } {
  if (previousSpans.length === 0 || numberOfOverlapSpans <= 0) {
    return { spans: [], tokenCounts: [] }
  }

  // Constraint 1: take at most numberOfOverlapSpans from end of previous chunk
  let overlapSpans = previousSpans.slice(-numberOfOverlapSpans)
  let overlapTokenCounts = previousTokenCounts.slice(-numberOfOverlapSpans)

  // Constraint 2: limit overlap tokens based on minimumNewContentRatio
  const maxOverlapTokens = Math.floor(availableTokenLimit * (1 - minimumNewContentRatio))
  while (overlapSpans.length > 0 && sum(overlapTokenCounts) > maxOverlapTokens) {
    overlapSpans = overlapSpans.slice(1)
    overlapTokenCounts = overlapTokenCounts.slice(1)
  }

  // Constraint 3: ensure overlap + next span fits within availableTokenLimit
  while (overlapSpans.length > 0 && sum(overlapTokenCounts) + nextSpanTokenCount > availableTokenLimit) {
    overlapSpans = overlapSpans.slice(1)
    overlapTokenCounts = overlapTokenCounts.slice(1)
  }

  return { spans: overlapSpans, tokenCounts: overlapTokenCounts }
}

export interface SplitSpansOptions {
  maxTokens?: number
  overlapSpans?: number
  minimumNewContentRatio?: number
  promptOverheadTokens?: number
}

/**
 * Split spans into chunks fitting within token limits.
 *
 * Adjacent chunks share up to ``overlapSpans`` spans for context continuity,
 * subject to token-aware constraints that guarantee each chunk has at least
 * ``minimumNewContentRatio`` fraction of new content.
 *
 * Uses a conservative safety margin for chunk sizing so that chunks
 * have headroom and don't overflow at runtime.
 *
 * @param spans Flat list of span objects to chunk.
 * @param options.maxTokens Maximum model input tokens.
 * @param options.overlapSpans Maximum number of spans shared between adjacent chunks.
 * @param options.minimumNewContentRatio Minimum fraction of each chunk that must be new
 *   content (not overlap).
 * @param options.promptOverheadTokens Tokens consumed by the prompt template itself.
 *   Subtracted from the budget so spans fill only the remaining space.
 * @returns List of span chunks. Each chunk fits within the effective token limit.
 */
export function splitSpansByTokens(spans: Span[], options: SplitSpansOptions = {}): Span[][] {
  if (spans.length === 0) {
    return []
  }

  const maxTokens = options.maxTokens ?? DEFAULT_MAX_INPUT_TOKENS
  const overlapSpans = options.overlapSpans ?? CHUNK_OVERLAP_SPANS
  const minimumNewContentRatio = options.minimumNewContentRatio ?? CHUNK_MIN_NEW_CONTENT_RATIO
  const promptOverheadTokens = options.promptOverheadTokens ?? 0

  const effectiveLimit = Math.floor(maxTokens * CHUNK_SAFETY_MARGIN) - promptOverheadTokens

  // Pre-compute token counts for all spans (O(n), done once).
  // indent=2 matches the actual serialization format sent to the LLM
  // (see serializeSpans / serializeSession). Without it, compact JSON
  // underestimates by ~30-50%, causing chunks to overflow at runtime.
  const spanTokenCounts = spans.map((span) => estimateTokens(JSON.stringify(spanToJSON(span), null, 2)))

  const chunks: Span[][] = []
  let previousChunkSpans: Span[] = []
  let previousChunkTokenCounts: number[] = []
  let spanIdx = 0

  while (spanIdx < spans.length) {
    let spanTokenCount = spanTokenCounts[spanIdx]!

    // Step 1: compute overlap from previous chunk
    const overlap = computeOverlap(
      previousChunkSpans,
      previousChunkTokenCounts,
      spanTokenCount,
      effectiveLimit,
      overlapSpans,
      minimumNewContentRatio,
    )

    // Initialize chunk with overlap
    let currentChunk = [...overlap.spans]
    const currentChunkTokenCounts = [...overlap.tokenCounts]
    let currentTokenCount = sum(overlap.tokenCounts)

    // Step 2: add new spans until limit or oversized span
    while (spanIdx < spans.length) {
      spanTokenCount = spanTokenCounts[spanIdx]!

      // Handle oversized span: isolate into its own chunk so it doesn't
      // poison neighbors. The LLM call for this chunk may still fail,
      // but at least surrounding spans get their own properly-sized chunks.
      if (spanTokenCount >= effectiveLimit) {
        if (currentChunk.length > 0) {
          chunks.push(currentChunk)
          currentChunk = []
        }

        chunks.push([spans[spanIdx]!])
        previousChunkSpans = [spans[spanIdx]!]
        previousChunkTokenCounts = [spanTokenCount]
        spanIdx += 1
        break
      }

      // Check if span fits in current chunk
      if (currentTokenCount + spanTokenCount > effectiveLimit) {
        break // chunk full -- finalize in Step 3
      }

      currentChunk.push(spans[spanIdx]!)
      currentChunkTokenCounts.push(spanTokenCount)
      currentTokenCount += spanTokenCount
      spanIdx += 1
    }

    // Step 3: finalize current chunk (skip if oversized span was just handled)
    if (currentChunk.length > 0) {
      chunks.push(currentChunk)
      previousChunkSpans = currentChunk
      previousChunkTokenCounts = currentChunkTokenCounts
    }
  }

  return chunks
}

/**
 * Merge failures from overlapping chunks, deduplicating by spanId.
 *
 * Keeps highest confidence per category when the same spanId appears
 * in multiple chunks.
 *
 * @param chunkResults List of failure lists, one per chunk.
 * @returns Deduplicated list of FailureItems.
 */
export function mergeChunkFailures(chunkResults: FailureItem[][]): FailureItem[] {
  const seen = new Map<string, FailureItem>()
  for (const chunk of chunkResults) {
    for (const failure of chunk) {
      const existing = seen.get(failure.spanId)
      if (!existing) {
        // Deep copy to avoid mutating originals
        seen.set(
          failure.spanId,
          new FailureItemClass({
            spanId: failure.spanId,
            category: [...failure.category],
            confidence: [...failure.confidence],
            evidence: [...failure.evidence],
          }),
        )
      } else {
        failure.category.forEach((cat, i) => {
          const idx = existing.category.indexOf(cat)
          if (idx >= 0) {
            if ((failure.confidence[i] ?? 0) > (existing.confidence[idx] ?? 0)) {
              existing.confidence[idx] = failure.confidence[i] ?? 0
              existing.evidence[idx] = failure.evidence[i] ?? ''
            }
          } else {
            existing.category.push(cat)
            existing.confidence.push(failure.confidence[i] ?? 0)
            existing.evidence.push(failure.evidence[i] ?? '')
          }
        })
      }
    }
  }
  return [...seen.values()]
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}
