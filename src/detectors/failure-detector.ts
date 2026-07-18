/**
 * Failure detection for agent execution sessions.
 *
 * Identifies semantic failures (hallucinations, task errors, tool misuse, etc.)
 * in Session traces using LLM-based analysis with automatic chunking fallback
 * for sessions exceeding context limits.
 */

import { Message, TextBlock, type Model } from '@strands-agents/sdk'
import {
  ConfidenceLevel,
  FailureDetectionStructuredOutputSchema,
  FailureItem,
  FailureOutput,
  type FailureError,
} from '../types/detector.js'
import type { Session } from '../types/trace.js'
import { mergeChunkFailures, splitSpansByTokens, wouldExceedContext, estimateTokens } from './chunking.js'
import { CONFIDENCE_MAP, MIN_CHUNK_SIZE } from './constants.js'
import { type FailureDetectionTemplate, getTemplate } from './prompt-templates/failure-detection/index.js'
import { flattenTracesToSpans, isContextExceeded, resolveModel, serializeSession, serializeSpans } from './utils.js'

/**
 * Map the categorical ``"low"|"medium"|"high"`` threshold to the numeric
 * value used for comparison (see ``CONFIDENCE_MAP``).
 */
export function resolveConfidenceThreshold(threshold: ConfidenceLevel): number {
  return CONFIDENCE_MAP[threshold]!
}

// Estimated token count of the prompt template with no session data.
// Computed lazily on first call and cached: render the template with an
// empty session and measure tokens. This is the fixed overhead per chunk
// that must be subtracted from the token budget so span data fills only
// the remaining space.
let cachedPromptOverheadTokens: number | undefined

export function getPromptOverheadTokens(): number {
  if (cachedPromptOverheadTokens === undefined) {
    const template = getTemplate('v0')
    const emptyPrompt = template.buildPrompt('[]')
    cachedPromptOverheadTokens = estimateTokens(template.SYSTEM_PROMPT + emptyPrompt)
  }
  return cachedPromptOverheadTokens
}

export interface DetectFailuresOptions {
  confidenceThreshold?: ConfidenceLevel
  model?: Model | string | null | undefined
}

/**
 * Detect semantic failures in an agent execution session.
 *
 * @param session The Session object to analyze.
 * @param options.confidenceThreshold Minimum categorical confidence to include a
 *   failure (``"low"`` | ``"medium"`` | ``"high"``). Internally mapped
 *   to ``0.5 | 0.75 | 0.9`` via ``CONFIDENCE_MAP`` before filtering.
 *   Defaults to ``"low"`` (include everything the LLM flagged).
 * @param options.model A Model instance, model ID string (wrapped in BedrockModel),
 *   or null (uses default).
 * @returns FailureOutput with list of FailureItems, each with spanId, category,
 *   confidence (float in [0.0, 1.0]), and evidence.
 */
export async function detectFailures(session: Session, options: DetectFailuresOptions = {}): Promise<FailureOutput> {
  const threshold = resolveConfidenceThreshold(options.confidenceThreshold ?? ConfidenceLevel.Low)
  const effectiveModel = resolveModel(options.model)
  const template = getTemplate('v0')
  const sessionJson = serializeSession(session)
  const userPrompt = template.buildPrompt(sessionJson)

  let raw: FailureItem[]
  if (wouldExceedContext(userPrompt)) {
    raw = await detectChunked(session, effectiveModel, template)
  } else {
    try {
      raw = await detectDirect(userPrompt, effectiveModel, template)
    } catch (error) {
      if (isContextExceeded(error)) {
        raw = await detectChunked(session, effectiveModel, template)
      } else {
        throw error
      }
    }
  }

  const filtered: FailureItem[] = []
  for (const f of raw) {
    const validIndices = f.confidence
      .map((confidence, index) => ({ confidence, index }))
      .filter(({ confidence }) => confidence >= threshold)
      .map(({ index }) => index)
    if (validIndices.length > 0) {
      filtered.push(
        new FailureItem({
          spanId: f.spanId,
          category: validIndices.map((i) => f.category[i]!),
          confidence: validIndices.map((i) => f.confidence[i]!),
          evidence: validIndices.map((i) => f.evidence[i]!),
        }),
      )
    }
  }
  return new FailureOutput({ sessionId: session.sessionId, failures: filtered })
}

/** Attempt direct LLM detection on the full session. */
async function detectDirect(
  userPrompt: string,
  model: Model,
  template: FailureDetectionTemplate,
): Promise<FailureItem[]> {
  const text = await callModel(model, template.SYSTEM_PROMPT, userPrompt)
  return parseTextResult(text)
}

/** Chunk session and detect failures per chunk, then merge. */
async function detectChunked(
  session: Session,
  model: Model,
  template: FailureDetectionTemplate,
): Promise<FailureItem[]> {
  const spans = flattenTracesToSpans(session.traces)

  if (spans.length <= MIN_CHUNK_SIZE) {
    return []
  }

  const chunks = splitSpansByTokens(spans, { promptOverheadTokens: getPromptOverheadTokens() })

  const chunkResults: FailureItem[][] = []
  for (const chunkSpans of chunks) {
    try {
      const chunkJson = serializeSpans(chunkSpans)
      const userPrompt = template.buildPrompt(chunkJson)
      const text = await callModel(model, template.SYSTEM_PROMPT, userPrompt)
      chunkResults.push(parseTextResult(text))
    } catch (error) {
      if (!isContextExceeded(error)) {
        throw error
      }
    }
  }

  return mergeChunkFailures(chunkResults)
}

/**
 * Call the model directly and return the full text response.
 *
 * Prompt delivery: everything goes in a single user message with no
 * separate system prompt. When the failure taxonomy and guidelines
 * are in the system role, the model treats them with higher authority and
 * over-applies categories (more false positives). Putting everything in
 * the user message gives the model a balanced view between "what to look
 * for" and "what actually happened".
 *
 * Uses Model.stream() in text mode to avoid tool-use structured output
 * overhead, which can degrade detection quality.
 */
export async function callModel(model: Model, systemPrompt: string, userPrompt: string): Promise<string> {
  const fullPrompt = `${systemPrompt}\n\n${userPrompt}`
  const messages = [new Message({ role: 'user', content: [new TextBlock(fullPrompt)] })]

  const chunks: string[] = []
  for await (const event of model.stream(messages)) {
    if (event.type === 'modelContentBlockDeltaEvent' && event.delta.type === 'textDelta') {
      chunks.push(event.delta.text)
    }
  }
  return chunks.join('')
}

/** Extract JSON from LLM response, stripping markdown fences if present. */
export function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  if (match) {
    return match[1]!.trim()
  }
  return text.trim()
}

/**
 * Parse raw LLM text response into FailureItem[].
 *
 * Returns an empty list on malformed JSON or validation errors rather than
 * crashing, to keep failure detection resilient to occasional bad model output.
 */
export function parseTextResult(text: string): FailureItem[] {
  let errors: FailureError[]
  try {
    const jsonStr = extractJson(text)
    const output = FailureDetectionStructuredOutputSchema.parse(JSON.parse(jsonStr))
    errors = output.errors
  } catch {
    return []
  }

  const items: FailureItem[] = []
  for (const err of errors) {
    // Validate element-wise correspondence
    if (!(err.category.length === err.evidence.length && err.evidence.length === err.confidence.length)) {
      continue
    }

    // Map the LLM's "low" | "medium" | "high" strings to numeric confidence
    // via CONFIDENCE_MAP. Unknown values map to 0.0 so they get filtered
    // out by any non-zero confidence threshold.
    const confidenceValues = err.confidence.map((c) =>
      typeof c === 'string' ? (CONFIDENCE_MAP[c.toLowerCase()] ?? 0.0) : 0.0,
    )

    items.push(
      new FailureItem({
        spanId: err.location,
        category: [...err.category],
        confidence: confidenceValues,
        evidence: [...err.evidence],
      }),
    )
  }
  return items
}
