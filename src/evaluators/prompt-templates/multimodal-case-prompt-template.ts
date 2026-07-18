/** Multimodal-specific prompt template functions. */

import type { EvaluationData } from '../../types/evaluation.js'
import { ImageData, MultimodalInput, coerceMultimodalInput } from '../../types/multimodal.js'

/** A strands SDK content block dict (matching Python's dict-based ContentBlock shape). */
export type ContentBlockDict = Record<string, unknown>

/**
 * Coerce a raw dict back to MultimodalInput when possible.
 *
 * When an experiment is saved via `Experiment.toDict` and reloaded via
 * `Experiment.fromDict`, `Case.validate` runs without the generic
 * `[MultimodalInput, str]` parameterization, so `case.input` comes back as
 * a raw object. This coercion happens at the single prompt-composer boundary
 * so the downstream `instanceof MultimodalInput` dispatch is correct.
 */
export function coerceMultimodalInputValue(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || value instanceof MultimodalInput) {
    return value instanceof MultimodalInput ? value : value
  }
  // Only coerce dicts that look like a MultimodalInput payload.
  if (!('instruction' in (value as Record<string, unknown>))) {
    return value
  }
  const coerced = coerceMultimodalInput(value)
  return coerced
}

/**
 * Resolve a media source to a concrete media data instance.
 *
 * Currently supports ImageData objects and strings (file paths, base64, data URLs).
 * To add a new modality (e.g., VideoData), add a check here and a corresponding content
 * block builder in `buildMediaContentBlock`.
 */
export function resolveMediaData(mediaSource: unknown): ImageData {
  if (mediaSource instanceof ImageData) {
    return mediaSource
  }
  if (typeof mediaSource === 'string') {
    return new ImageData({ source: mediaSource })
  }
  throw new TypeError(
    `Expected ImageData or str for media source, got ${typeof mediaSource}. ` +
      `Supported: ImageData, file path, base64, data URL.`,
  )
}

/**
 * Build a strands SDK content block from a media data instance.
 *
 * Returns the appropriate content block dict for the media type. Currently
 * only ImageData is supported; to add new modalities, add a branch that returns
 * the correct content block key (e.g., "video", "document").
 *
 * Note: Node has no synchronous network/file I/O, so resolving media bytes is
 * async even though Python's `to_bytes` is synchronous. This is the one allowed
 * structural deviation from the Python source.
 */
export async function buildMediaContentBlock(mediaData: ImageData): Promise<ContentBlockDict> {
  if (mediaData instanceof ImageData) {
    const mediaFormat = mediaData.format || 'png'
    const mediaBytes = await mediaData.toBytes()
    return { image: { format: mediaFormat, source: { bytes: mediaBytes } } }
  }

  throw new TypeError(`Unsupported media type for content block: ${typeof mediaData}`)
}

/**
 * Compose the evaluation prompt for a multimodal test case.
 *
 * Dispatch is data-driven: when the input is a `MultimodalInput` carrying
 * media, a list of strands ContentBlock dicts (media + text) is returned;
 * otherwise a plain text prompt is returned for text-only (LLM) evaluation.
 *
 * The media block uses the strands SDK ContentBlock format, e.g. for images:
 *
 *     {"image": {"format": "jpeg", "source": {"bytes": ...}}}
 *
 * @param evaluationCase Evaluation data containing multimodal input and outputs.
 * @param rubric Evaluation criteria to apply.
 * @param includeInputs Whether to include the instruction in the prompt.
 * @returns Either a text prompt string or a list of strands ContentBlock dicts.
 * @throws TypeError If `actualOutput` is missing or media data is invalid.
 */
export async function composeMultimodalTestPrompt(
  evaluationCase: EvaluationData,
  rubric: string,
  includeInputs = true,
): Promise<string | ContentBlockDict[]> {
  // Coerce raw dicts back to MultimodalInput (save/load round-trip safety).
  const input = coerceMultimodalInputValue(evaluationCase.input)

  // Build text portion of the prompt
  const textParts: string[] = [
    'Evaluate this singular test case. THE FINAL SCORE MUST BE A DECIMAL BETWEEN 0.0 AND 1.0 ' +
      '(NOT 0 to 10 OR 0 to 100). \n',
  ]

  if (includeInputs && input instanceof MultimodalInput) {
    const instruction = input.instruction
    const context = input.context
    const inputText = context ? `Context: ${context}\nInstruction: ${instruction}` : instruction
    textParts.push(`<Input>${inputText}</Input>\n`)
  } else if (includeInputs) {
    textParts.push(`<Input>${formatValue(input)}</Input>\n`)
  }

  if (evaluationCase.actualOutput === null || evaluationCase.actualOutput === undefined) {
    throw new TypeError("Please make sure the task function return the output or a dictionary with the key 'output'.")
  }
  textParts.push(`<Output>${formatValue(evaluationCase.actualOutput)}</Output>\n`)

  if (evaluationCase.expectedOutput !== null && evaluationCase.expectedOutput !== undefined) {
    textParts.push(`<ExpectedOutput>${formatValue(evaluationCase.expectedOutput)}</ExpectedOutput>\n`)
  }

  textParts.push(`<Rubric>${rubric}</Rubric>`)

  const evaluationText = textParts.join('')

  // Data-driven dispatch: include media only when the input carries it.
  if (input instanceof MultimodalInput) {
    const media = input.media

    if (!media || (Array.isArray(media) && media.length === 0)) {
      console.warn('MultimodalInput has empty media; evaluating as text-only.')
      return evaluationText
    }

    // Normalize to list
    let mediaList: unknown[]
    if (Array.isArray(media)) {
      mediaList = media
    } else if (media instanceof ImageData) {
      mediaList = [media]
    } else {
      mediaList = [resolveMediaData(media)]
    }

    // Build content blocks: all media first, then text
    const messages: ContentBlockDict[] = []
    for (const mediaItem of mediaList) {
      const mediaData = resolveMediaData(mediaItem)
      const contentBlock = await buildMediaContentBlock(mediaData)
      messages.push(contentBlock)
    }

    messages.push({ text: evaluationText })
    return messages
  }

  return evaluationText
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value
  const serialized = JSON.stringify(value)
  return serialized === undefined ? String(value) : serialized
}
