/** Correctness evaluator for multimodal tasks. */

import type { Model } from '@strands-agents/sdk'
import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'
import { CORRECTNESS_RUBRIC_V0 } from './prompt-templates/multimodal/index.js'

export interface SpecializedMultimodalOptions {
  model?: Model | string | null
  rubric?: string | null
  includeInputs?: boolean
  systemPrompt?: string | null
  referenceSuffix?: string | null
  usesEnvironmentState?: boolean
  name?: string
}

/**
 * Evaluates correctness of multimodal responses (P0).
 *
 * Assesses whether the response is factually accurate and sufficiently complete
 * given the media content and the instruction. Ships with an image-to-text rubric
 * by default; pass a custom rubric for other media types.
 *
 * Automatically appends a reference comparison suffix when `expectedOutput` is provided.
 */
export class MultimodalCorrectnessEvaluator extends MultimodalOutputEvaluator {
  constructor(options: SpecializedMultimodalOptions = {}) {
    super({
      rubric: options.rubric != null ? options.rubric : CORRECTNESS_RUBRIC_V0,
      ...(options.model !== undefined && { model: options.model }),
      ...(options.includeInputs !== undefined && { includeInputs: options.includeInputs }),
      ...(options.systemPrompt !== undefined && { systemPrompt: options.systemPrompt }),
      ...(options.referenceSuffix !== undefined && { referenceSuffix: options.referenceSuffix }),
      ...(options.usesEnvironmentState !== undefined && { usesEnvironmentState: options.usesEnvironmentState }),
      ...(options.name !== undefined && { name: options.name }),
    })
  }
}
